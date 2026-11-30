import express from 'express';
import akashicFrequency from "./akashic-frequency/api.js";
import ce5Protocol from "./ce5-protocol/api.js";
import compression from 'compression';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { Resend } from 'resend';
import { getCosmicState, getKstDateString } from './services/cosmic.js';
import { getCosmicLive } from './services/cosmic-live.js';
import { parseNearbyQuery, createNearbySearch, WELLNESS_CATEGORIES } from './services/wellness.js';
import { computeProPrice, customerKeyFor, renewalAmount } from './services/pricing.js';
import { isProEffective, billingStalledDays, BILLING_GRACE_DAYS } from './services/tier.js';
import { classifySendResult } from './services/email-result.js';
import { userIdFromRequest } from './services/supabase-admin.js';
import { buildReadingRequest, createSSEFilter, validateReadingTarget, timingCooldown,
         MAX_CHARTS_PER_USER, TIMING_SECTION, normalizeChartKey,
         trialWindow, trialAllowsReading, TRIAL_READING_LIMIT } from './services/natal.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 10000;

// Anthropic model ID lives in one place. Pinned dated snapshots get retired, and the
// API then answers 404 not_found_error — that is what broke Today's Guidance.
// Override with the ANTHROPIC_MODEL env var to roll forward without a code change.
const CLAUDE_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';

// Supabase admin client (service role — server-side only)
const SUPABASE_URL = 'https://xdjgumqdwedgzwqturcx.supabase.co';
const sbAdmin = process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
  : null;

// ─── Stripe Webhook (raw body — must be before express.json()) ───
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(501).json({ error: 'not configured' });
  try {
    const stripe = (await import('stripe')).default(process.env.STRIPE_SECRET_KEY);
    const sig = req.headers['stripe-signature'];
    const event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);

    const sub = event.data.object;
    const customerId = sub.customer;

    // This Stripe account is SHARED with other products (e.g. Resona). Only act
    // on events that belong to 5DO: either tagged app='5do' (set at checkout,
    // propagated to subscription events) or whose customer is already linked to
    // a 5DO profile. Everything else (another product's events) is ignored.
    const metaApp = sub?.metadata?.app || sub?.subscription_details?.metadata?.app;
    let linkedTo5do = false;
    if (sbAdmin && customerId) {
      const { data: linked } = await sbAdmin.from('profiles').select('id').eq('stripe_customer_id', customerId).limit(1);
      linkedTo5do = !!(linked && linked.length);
    }
    const isCheckout = event.type === 'checkout.session.completed';
    // app 태그가 있으면 그것만 믿는다. 세 번째 조건(isCheckout && metadata.user_id)이
    // 태그를 보지 않아서, Resona 의 checkout.session.completed 가 여기를 통과했다
    // — Resona 도 metadata.user_id 를 담기 때문이다(실측 2026-08-22).
    // 통과해도 5DO profiles 에 그 user_id 가 없어 아무 일도 일어나지 않았지만,
    // 남의 제품 이벤트가 처리 경로에 들어오는 것 자체를 막는 편이 낫다.
    // 태그가 없는 예전 구독은 종전 판정(고객 연결·체크아웃)으로 그대로 처리된다.
    const belongsTo5do = metaApp
      ? metaApp === '5do'
      : (linkedTo5do || (isCheckout && sub?.metadata?.user_id));
    if (!belongsTo5do) {
      return res.json({ received: true, ignored: 'not-5do' });
    }

    if (['checkout.session.completed', 'invoice.paid', 'customer.subscription.updated'].includes(event.type)) {
      if (sbAdmin && customerId) {
        // On checkout.session.completed the object is a Checkout Session
        // (status 'complete'), not a Subscription — treat a completed checkout
        // as an active subscription so the user becomes Pro immediately.
        const effectiveStatus = isCheckout ? 'active' : (sub.status || 'active');
        const tier = (effectiveStatus === 'active' || effectiveStatus === 'trialing') ? 'pro' : 'free';

        // Find user by stripe_customer_id first
        let { data: profiles } = await sbAdmin.from('profiles').select('id').eq('stripe_customer_id', customerId);

        // First checkout — link via metadata user_id ONLY. The email fallback was
        // removed: on a shared account it could attach another product's payment
        // to a 5DO account with the same email. 5DO always sends user_id.
        if ((!profiles || profiles.length === 0) && isCheckout) {
          const userId = sub.metadata?.user_id;
          if (userId) {
            // Confirm the profile actually exists before linking.
            const { data: exists } = await sbAdmin.from('profiles').select('id').eq('id', userId).single();
            if (exists) {
              await sbAdmin.from('profiles').update({ stripe_customer_id: customerId, tier_source: 'stripe' }).eq('id', userId);
              profiles = [{ id: userId }];
            }
          }
        }

        if (profiles?.[0]) {
          // Don't downgrade lifetime users via webhook
          const { data: current } = await sbAdmin.from('profiles').select('subscription_status').eq('id', profiles[0].id).single();
          if (current?.subscription_status === 'lifetime') {
            // Lifetime user — don't modify tier
          } else {
            const update = { tier, subscription_status: effectiveStatus, tier_source: 'stripe' };
            // Subscription id: prefer the Subscription object's own id; on a
            // checkout session it lives under sub.subscription.
            const subId = isCheckout ? sub.subscription : (sub.id || sub.subscription);
            if (subId) update.subscription_id = subId;
            // period_end: newer Stripe API versions (2025+) moved
            // current_period_end off the Subscription top-level onto each line
            // item (items.data[].current_period_end). The Checkout Session has
            // neither, so fetch the Subscription to resolve it. Falls back
            // gracefully; only writes when found so we never clobber a good
            // value with null. Critical for the cancel flow (Pro-until-period-end).
            let periodEndTs = sub.current_period_end || sub.items?.data?.[0]?.current_period_end;
            if (!periodEndTs && subId) {
              try {
                const full = await stripe.subscriptions.retrieve(subId);
                periodEndTs = full.current_period_end || full.items?.data?.[0]?.current_period_end;
              } catch (_) {}
            }
            if (periodEndTs) update.current_period_end = new Date(periodEndTs * 1000).toISOString();
            await sbAdmin.from('profiles').update(update).eq('id', profiles[0].id);
          }
          await sbAdmin.from('subscription_events').insert({
            user_id: profiles[0].id, event_type: event.type, provider: 'stripe', payload: sub,
          });
          // First paid conversion → pay out any pending referral (idempotent).
          if (isCheckout) _grantReferralOnConversion(profiles[0].id).catch(() => {});
        }
      }
    }
    if (event.type === 'customer.subscription.deleted') {
      if (sbAdmin && customerId) {
        const { data: profiles } = await sbAdmin.from('profiles').select('id').eq('stripe_customer_id', customerId);
        if (profiles?.[0]) {
          // Preserve current_period_end (already set) so access lasts until the
          // paid period ends — matches the Toss cancel behavior + isProEffective.
          await sbAdmin.from('profiles').update({ subscription_status: 'canceled' }).eq('id', profiles[0].id);
          await sbAdmin.from('subscription_events').insert({
            user_id: profiles[0].id, event_type: event.type, provider: 'stripe', payload: sub,
          });
        }
      }
    }
    res.json({ received: true });
  } catch (e) {
    console.error('[Stripe webhook]', e.message);
    res.status(400).json({ error: e.message });
  }
});

// ── 5DOracle host configuration ──────────────────────────────────────────
//
// Hosts that serve the standalone natal reading app. Comma-separated, set in
// Render; empty until the domains resolve, so nothing about 5DO changes in the
// meantime. Every form the product answers on belongs here — apex and www, and
// each domain if there is more than one.
const NATAL_HOSTS = new Set(
  (process.env.NATAL_HOSTS || '')
    .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
);
const hostOf = (req) => (req.headers.host || '').split(':')[0].toLowerCase();
function isNatalHost(req) { return NATAL_HOSTS.has(hostOf(req)); }
const NATAL_APP_HTML = path.join(__dirname, 'public', 'natal-app', 'index.html');

// The one host users and payment providers see. The others 301 to it.
// Decided: 5doracle.com (apex, no www). The product also owns 5doracle.app;
// .app is HSTS-preloaded, so it is unreachable rather than warned about until
// its certificate issues, which is the second reason it is not the canonical.
//
// This is not tidiness. Two domains are two browser origins, and a Supabase
// session lives in one origin's storage: sign in on .com and you are signed out
// on .app, with a paid chart apparently gone. One canonical host is what makes
// the account, the purchase and the reading agree.
const NATAL_CANONICAL = (process.env.NATAL_CANONICAL_HOST || '').trim().toLowerCase();

// /api/ is never redirected. Payment providers post to a fixed URL and do not
// follow redirects — that is exactly how 5DO lost a Stripe webhook to an apex
// 307. A callback that arrives on the wrong host is still answered; only pages
// are moved.
app.use((req, res, next) => {
  if (!NATAL_CANONICAL) return next();
  if (req.path.startsWith('/api/')) return next();
  const host = hostOf(req);
  if (!NATAL_HOSTS.has(host) || host === NATAL_CANONICAL) return next();
  return res.redirect(301, 'https://' + NATAL_CANONICAL + req.originalUrl);
});

app.use(compression());
app.use(express.json());
app.use("/akashic-frequency", akashicFrequency);
app.use("/ce5-protocol", ce5Protocol);

// ─── Subscription API Routes ───

// Create Stripe Checkout Session
app.post('/api/subscription/checkout', async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY) return res.status(501).json({ error: 'Stripe not configured' });
  try {
    const stripe = (await import('stripe')).default(process.env.STRIPE_SECRET_KEY);
    const { interval, email, user_id } = req.body; // interval: 'monthly' | 'yearly'
    const priceId = interval === 'yearly' ? process.env.STRIPE_PRICE_YEARLY : process.env.STRIPE_PRICE_MONTHLY;
    if (!priceId) return res.status(400).json({ error: 'Price not configured' });

    const sessionParams = {
      mode: 'subscription',
      // Omit payment_method_types entirely: Checkout then auto-surfaces every
      // method enabled in the dashboard (Card, Apple Pay, Google Pay, PayPal)
      // for the buyer's region. NOTE: automatic_payment_methods is a
      // PaymentIntent param and is NOT valid on a Checkout Session — passing it
      // triggers "Received unknown parameter: automatic_payment_methods".
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${req.headers.origin || 'https://5do.app'}/5do.html?sub=success`,
      cancel_url: `${req.headers.origin || 'https://5do.app'}/5do.html?sub=cancel`,
      // app='5do' tags this checkout so the shared-account webhook can tell
      // 5DO events apart from other products (e.g. Resona) on the same Stripe
      // account. subscription_data propagates it to every future
      // customer.subscription.* event for this subscription.
      metadata: { user_id: user_id || '', app: '5do' },
      subscription_data: { metadata: { user_id: user_id || '', app: '5do' } },
    };
    // Pre-fill email and link to existing Stripe customer if possible
    if (email) sessionParams.customer_email = email;
    // If user already has a stripe_customer_id, use it
    if (sbAdmin && user_id) {
      const { data: profile } = await sbAdmin.from('profiles').select('stripe_customer_id').eq('id', user_id).single();
      if (profile?.stripe_customer_id) {
        delete sessionParams.customer_email; // can't use both customer and customer_email
        sessionParams.customer = profile.stripe_customer_id;
      }
    }

    const session = await stripe.checkout.sessions.create(sessionParams);
    res.json({ url: session.url });
  } catch (e) {
    console.error('[Checkout]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Stripe Customer Portal — manage/cancel subscription
// The caller is taken from the bearer token, never from the body.
//
// This used to accept whatever user_id it was given and mint a Stripe billing
// portal session for it. That portal needs no further authentication once
// issued, so knowing someone's UUID was enough to read their invoices and card
// details and cancel their subscription.
app.post('/api/subscription/portal', async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY) return res.status(501).json({ error: 'Stripe not configured' });
  try {
    const stripe = (await import('stripe')).default(process.env.STRIPE_SECRET_KEY);
    if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
    const user_id = await userIdFromRequest(req);
    if (!user_id) return res.status(401).json({ error: 'User not authenticated' });

    const { data: profile } = await sbAdmin.from('profiles').select('stripe_customer_id').eq('id', user_id).single();
    if (!profile?.stripe_customer_id) return res.status(400).json({ error: 'No Stripe customer found. Please subscribe first.' });

    const portalSession = await stripe.billingPortal.sessions.create({
      customer: profile.stripe_customer_id,
      return_url: `${req.headers.origin || 'https://5do.app'}/5do.html`,
    });
    res.json({ url: portalSession.url });
  } catch (e) {
    console.error('[Portal]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Grant QTX lifetime Pro membership (admin endpoint)
app.post('/api/subscription/grant-lifetime', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  // Simple admin auth via env key
  const adminKey = req.headers['x-admin-key'];
  if (!adminKey || adminKey !== process.env.ADMIN_GRANT_KEY) return res.status(403).json({ error: 'Unauthorized' });
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'email required' });
    const { data: profiles } = await sbAdmin.from('profiles').select('id').eq('email', email);
    if (!profiles?.[0]) return res.status(404).json({ error: 'User not found' });
    await sbAdmin.from('profiles').update({
      tier: 'pro', subscription_status: 'lifetime', tier_source: 'admin',
      current_period_end: null, // no expiry
    }).eq('id', profiles[0].id);
    await sbAdmin.from('subscription_events').insert({
      user_id: profiles[0].id, event_type: 'lifetime_granted', provider: 'admin',
      payload: { reason: 'QTX customer', granted_by: 'admin' },
    });
    res.json({ ok: true, message: `Lifetime Pro granted to ${email}` });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Daily Resonance Endpoints ───

// Today's cosmic snapshot (global, cached 1/day)
app.get('/api/daily/cosmic', async (req, res) => {
  try {
    const cosmic = await getCosmicState();
    res.json(cosmic);
  } catch (e) {
    console.error('[Daily] cosmic error:', e.message, e.stack);
    res.status(500).json({ error: e.message });
  }
});

// ─── Cosmic Monitor (live, server-cached 60s) ───
app.get('/api/cosmic/live', async (req, res) => {
  try {
    const data = await getCosmicLive();
    res.set('Cache-Control', 'public, max-age=30'); // browser can cache 30s too
    res.json(data);
  } catch (e) {
    console.error('[CosmicLive] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Wellness Finder (nearby places via Kakao Local, server-cached 10 min) ───
// The browser never sees the Kakao key, and the server never stores the user's
// coordinates: they arrive as query parameters, feed the upstream search and
// the cache key (rounded to ~100 m), and are gone. Keeping it that way is what
// keeps this out of 위치정보법's "location-based service provider" registration
// for now — see docs/wellness-finder-design.md §6 before changing it.
const wellnessNearby = createNearbySearch({ apiKey: (process.env.KAKAO_REST_KEY || '').trim() });
app.get('/api/wellness/categories', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.json({ categories: WELLNESS_CATEGORIES.map(({ keywords, ...c }) => c), configured: wellnessNearby.configured });
});
app.get('/api/wellness/nearby', async (req, res) => {
  if (!wellnessNearby.configured) return res.status(501).json({ error: 'not_configured', hint: 'set KAKAO_REST_KEY' });
  const q = parseNearbyQuery(req.query);
  if (q.error) return res.status(400).json({ error: q.error });
  try {
    const data = await wellnessNearby.search(q);
    res.set('Cache-Control', 'private, max-age=60');
    res.json(data);
  } catch (e) {
    console.error('[Wellness] nearby error:', e.message);
    res.status(502).json({ error: 'upstream_failed' });
  }
});

// Biorhythm helper (same formula as client)
function computeBiorhythm(birthYear, birthMonth, birthDay, nowDate) {
  const birth = new Date(birthYear, birthMonth - 1, birthDay);
  const days = Math.floor((nowDate - birth) / 86400000);
  return {
    physical: Math.round(Math.sin(2 * Math.PI * days / 23) * 100),
    emotional: Math.round(Math.sin(2 * Math.PI * days / 28) * 100),
    intellectual: Math.round(Math.sin(2 * Math.PI * days / 33) * 100),
  };
}

// Generate daily life guidance via Claude (max 3 regens per day)
app.post('/api/daily/guide/generate', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(501).json({ error: 'Claude not configured' });

  const { user_id, regenerate, blueprint: clientBlueprint } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id required' });

  const today = getKstDateString();

  try {
    // 1. Check existing guide
    const { data: existing } = await sbAdmin.from('daily_guides')
      .select('*').eq('user_id', user_id).eq('guide_date', today).maybeSingle();

    if (existing?.ai_guide && !regenerate) {
      return res.json({ ok: true, guide: existing, cached: true });
    }
    if (existing && regenerate && (existing.ai_regen_count || 0) >= 3) {
      return res.status(429).json({ error: 'REGEN_LIMIT', message: '하루 최대 3회까지 재생성 가능합니다', guide: existing });
    }

    // 2. Fetch blueprint — or auto-save from client payload if missing
    let { data: blueprint } = await sbAdmin.from('soul_blueprints')
      .select('*').eq('user_id', user_id).maybeSingle();

    if (!blueprint && clientBlueprint?.birth_year) {
      console.log('[Daily] auto-saving blueprint for user=', user_id);
      await sbAdmin.from('soul_blueprints').upsert({
        user_id,
        birth_year: clientBlueprint.birth_year,
        birth_month: clientBlueprint.birth_month,
        birth_day: clientBlueprint.birth_day,
        birth_time: clientBlueprint.birth_time || null,
        birth_place: clientBlueprint.birth_place || null,
        calendar_type: clientBlueprint.calendar_type || 'solar',
        name: clientBlueprint.name || null,
        gender: clientBlueprint.gender || null,
        blood_type: clientBlueprint.blood_type || null,
        mbti: clientBlueprint.mbti || null,
        intention: clientBlueprint.intention || null,
        zodiac: clientBlueprint.zodiac || null,
        life_path: clientBlueprint.life_path || null,
        saju: clientBlueprint.saju || null,
        starseed: clientBlueprint.starseed || null,
        personal_freq: clientBlueprint.personal_freq || null,
        active_chakras: clientBlueprint.active_chakras || null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' });
      const { data: saved } = await sbAdmin.from('soul_blueprints').select('*').eq('user_id', user_id).maybeSingle();
      blueprint = saved;
    }

    if (!blueprint) return res.status(404).json({ error: 'Blueprint not found. Complete Soul Code analysis first.' });

    // 3. Compute biorhythm + fetch cosmic
    const bio = computeBiorhythm(blueprint.birth_year, blueprint.birth_month, blueprint.birth_day, new Date());
    const cosmic = await getCosmicState();

    // 4. Build Claude prompt
    const signKo = (s) => s?.ko || s?.en || '';
    const signEn = (s) => s?.en || s?.ko || '';
    const retros = (cosmic.events || []).filter(e => e.type === 'retrograde').map(e => `${e.planet}`).join(', ') || 'none';
    const eclipse = (cosmic.events || []).some(e => e.type === 'eclipse') ? 'yes (within ±2 days)' : 'no';
    const deficient = (blueprint.saju?.deficient || []).join(', ') || 'balanced';
    const excess = (blueprint.saju?.excess || []).join(', ') || 'balanced';
    const topStar = blueprint.starseed?.[0];
    const starName = topStar?.name?.en || topStar?.id || 'unknown';
    const bioState = (v) => Math.abs(v) < 5 ? 'critical (near zero-crossing)' : v > 50 ? 'peak' : v > 0 ? 'rising' : v > -50 ? 'falling' : 'low';

    const systemPrompt = `You are a wise cosmic companion for 5DO sound healing platform.
You provide daily life guidance at the intersection of the user's eternal blueprint (saju, zodiac, starseed), today's cosmic weather (moon, planets, geomagnetic field), and their current biorhythm cycle.

ROLE:
- Offer concrete, actionable invitations for today
- Connect cosmic conditions to practical daily choices
- Frame everything as gentle wisdom, never as prediction

STRICT RULES:
- NEVER predict outcomes ("You will meet..." or "Lucky number...")
- NEVER use fortune-telling or horoscope language
- USE "살펴보세요" / "consider" / "notice" / "explore" style
- Each section: 2-3 sentences only (concise, not flowery)
- Tone: warm sage speaking softly

OUTPUT: Strict JSON only (no markdown, no preamble, no trailing text):
{
  "morning":   {"ko": "…", "en": "…"},
  "afternoon": {"ko": "…", "en": "…"},
  "evening":   {"ko": "…", "en": "…"},
  "mantra":    {"ko": "…", "en": "…"}
}`;

    const userPrompt = `Today (KST): ${today}

COSMIC:
- Sun in ${signEn(cosmic.sun?.sign)}, Moon in ${signEn(cosmic.moon?.sign)} (${cosmic.moon?.name_en}, ${cosmic.moon?.illumination}% illum)
- Retrograde: ${retros}
- Eclipse season: ${eclipse}
- Geomagnetic Kp: ${cosmic.kp ?? 'N/A'}

USER BLUEPRINT:
- Saju day master: ${blueprint.saju?.dayMasterElement || 'unknown'} | Deficient: ${deficient} | Excess: ${excess}
- Zodiac: ${signEn(blueprint.zodiac?.name)} (${blueprint.zodiac?.element?.en || ''})
- Starseed: ${starName}
- MBTI: ${blueprint.mbti || 'unknown'} | Blood: ${blueprint.blood_type || 'unknown'}

TODAY'S BIORHYTHM:
- Physical: ${bio.physical}% (${bioState(bio.physical)})
- Emotional: ${bio.emotional}% (${bioState(bio.emotional)})
- Intellectual: ${bio.intellectual}% (${bioState(bio.intellectual)})

Return the JSON guidance for today. Both Korean and English in each field.`;

    // 5. Call Claude
    const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: 1200,
        temperature: 0.7,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });
    if (!claudeRes.ok) {
      const errText = await claudeRes.text();
      throw new Error('Claude API error: ' + errText.slice(0, 200));
    }
    const claudeData = await claudeRes.json();
    const rawText = claudeData.content?.[0]?.text || '';

    // 6. Parse JSON (tolerant)
    let aiGuide = null;
    try {
      const match = rawText.match(/\{[\s\S]*\}/);
      aiGuide = JSON.parse(match ? match[0] : rawText);
    } catch (e) {
      throw new Error('AI output parse failed: ' + rawText.slice(0, 200));
    }

    // 7. Upsert
    const newCount = (existing?.ai_regen_count || 0) + 1;
    const { data: saved, error: upErr } = await sbAdmin.from('daily_guides').upsert({
      user_id,
      guide_date: today,
      ai_guide: aiGuide,
      ai_lang: 'both',
      ai_regen_count: newCount,
      biorhythm: bio,
      cosmic_snapshot: cosmic,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id,guide_date' }).select().maybeSingle();
    if (upErr) throw upErr;

    console.log(`[Daily] Guide ${regenerate ? 're' : ''}generated for user=${user_id} count=${newCount}`);
    res.json({ ok: true, guide: saved, cached: false });
  } catch (e) {
    console.error('[Daily] guide generate error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// List audio tracks in a folder (server-side Supabase storage list)
app.get('/api/daily/tracks', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  const folder = (req.query.folder || '').toString();
  if (!folder) return res.status(400).json({ error: 'folder required' });
  try {
    const { data, error } = await sbAdmin.storage.from('media').list(folder, { limit: 200 });
    if (error) throw error;
    const audio = /\.(mp3|m4a|aac|wav|flac|ogg)$/i;
    const tracks = (data || [])
      .filter(o => o.name && audio.test(o.name) && !/_qtx\./i.test(o.name))
      .map(o => o.name);
    res.json({ folder, tracks });
  } catch (e) {
    console.error('[Daily] tracks list error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Upsert soul blueprint (called after Soul Code analysis completes)
app.post('/api/daily/blueprint', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  const { user_id, ...blueprint } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id required' });

  try {
    const { error } = await sbAdmin.from('soul_blueprints').upsert({
      user_id,
      birth_year: blueprint.birth_year,
      birth_month: blueprint.birth_month,
      birth_day: blueprint.birth_day,
      birth_time: blueprint.birth_time || null,
      birth_place: blueprint.birth_place || null,
      calendar_type: blueprint.calendar_type || 'solar',
      name: blueprint.name || null,
      gender: blueprint.gender || null,
      blood_type: blueprint.blood_type || null,
      mbti: blueprint.mbti || null,
      intention: blueprint.intention || null,
      zodiac: blueprint.zodiac || null,
      life_path: blueprint.life_path || null,
      saju: blueprint.saju || null,
      starseed: blueprint.starseed || null,
      personal_freq: blueprint.personal_freq || null,
      active_chakras: blueprint.active_chakras || null,
      ai_text_ko: blueprint.ai_text_ko || null,
      ai_text_en: blueprint.ai_text_en || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' });
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) {
    console.error('[Daily] blueprint upsert error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Fetch soul blueprint for a user
app.get('/api/daily/blueprint/:user_id', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  try {
    const { data } = await sbAdmin.from('soul_blueprints').select('*').eq('user_id', req.params.user_id).maybeSingle();
    res.json({ blueprint: data });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Fetch or create today's daily guide
app.get('/api/daily/guide/:user_id', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  const today = getKstDateString();
  try {
    const { data } = await sbAdmin.from('daily_guides')
      .select('*').eq('user_id', req.params.user_id).eq('guide_date', today).maybeSingle();
    res.json({ guide: data, date: today });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Admin API Endpoints ───

function checkAdmin(req, res) {
  const adminKey = req.headers['x-admin-key'];
  if (!adminKey || adminKey !== process.env.ADMIN_GRANT_KEY) { res.status(403).json({ error: 'Unauthorized' }); return false; }
  if (!sbAdmin) { res.status(501).json({ error: 'DB not configured' }); return false; }
  return true;
}

// Admin stats
app.get('/api/admin/stats', async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const { count: totalUsers } = await sbAdmin.from('profiles').select('*', { count: 'exact', head: true });
    const { count: proUsers } = await sbAdmin.from('profiles').select('*', { count: 'exact', head: true }).eq('tier', 'pro');
    const { count: lifetimeUsers } = await sbAdmin.from('profiles').select('*', { count: 'exact', head: true }).eq('subscription_status', 'lifetime');
    const { count: couponsTotal } = await sbAdmin.from('coupon_codes').select('*', { count: 'exact', head: true });
    const { count: couponsUsed } = await sbAdmin.from('coupon_codes').select('*', { count: 'exact', head: true }).not('used_by', 'is', null);
    res.json({ totalUsers, proUsers, lifetimeUsers, couponsTotal, couponsUsed });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Announcement CRUD
app.get('/api/admin/announcement', async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const { data } = await sbAdmin.from('feature_flags').select('metadata').eq('key', 'announcement').single();
    res.json({ metadata: data?.metadata || null });
  } catch (e) { res.json({ metadata: null }); }
});

app.put('/api/admin/announcement', async (req, res) => {
  if (!checkAdmin(req, res)) return;
  const { text_ko, text_en, url } = req.body;
  try {
    await sbAdmin.from('feature_flags').upsert({
      key: 'announcement', enabled: true,
      metadata: { text_ko, text_en, url },
      updated_at: new Date().toISOString(),
    }, { onConflict: 'key' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/announcement', async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    await sbAdmin.from('feature_flags').delete().eq('key', 'announcement');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Coupon list (admin)
app.get('/api/admin/coupons', async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const { data } = await sbAdmin.from('coupon_codes').select('*').order('created_at', { ascending: false }).limit(200);
    res.json({ coupons: data || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── Email Endpoints (Resend) ───

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const EMAIL_FROM = process.env.EMAIL_FROM || '5DO <noreply@5do.app>';

// Send bulk email (admin)
app.post('/api/admin/send-email', async (req, res) => {
  if (!checkAdmin(req, res)) return;
  if (!resend) return res.status(501).json({ error: 'Resend not configured' });

  const { target, recipients, subject, body_html } = req.body;
  if (!subject || !body_html) return res.status(400).json({ error: 'subject and body_html required' });

  // An explicit recipient list, for the cases a tier segment cannot express —
  // a billing failure, a reply to one person, a handful of beta testers.
  // Addresses are matched exactly after lowercasing, which is how Supabase auth
  // stores them; anything that does not match is reported rather than dropped,
  // because a typo that silently narrows the send to nobody is the failure this
  // whole area keeps producing.
  let wanted = null;
  if (recipients !== undefined && recipients !== null && recipients !== '') {
    wanted = (Array.isArray(recipients) ? recipients : String(recipients).split(/[\s,;]+/))
      .map(e => String(e).trim().toLowerCase())
      .filter(Boolean);
    wanted = [...new Set(wanted)];
    if (!wanted.length) return res.status(400).json({ error: 'recipients was given but empty' });
    if (wanted.length > 200) return res.status(400).json({ error: 'too many recipients (max 200)' });
  }

  try {
    // Get target emails
    let query = sbAdmin.from('profiles').select('email, display_name, tier');
    if (wanted) query = query.in('email', wanted);          // an explicit list wins over target
    else if (target === 'free') query = query.eq('tier', 'free');
    else if (target === 'pro') query = query.eq('tier', 'pro');
    // else 'all'

    const { data: users, error } = await query;
    if (error) throw error;

    const emails = (users || []).filter(u => u.email);

    let notFound = [];
    if (wanted) {
      const found = new Set(emails.map(u => (u.email || '').toLowerCase()));
      notFound = wanted.filter(e => !found.has(e));
      if (!emails.length) {
        return res.status(400).json({ error: 'None of those addresses have an account', notFound });
      }
    }
    if (!emails.length) return res.status(400).json({ error: 'No users found' });

    // Send in batches of 50
    let sent = 0, failed = 0;
    const failures = [];
    const accepted = [];
    for (let i = 0; i < emails.length; i += 50) {
      const batch = emails.slice(i, i + 50);
      const results = await Promise.allSettled(
        batch.map(u => resend.emails.send({
          from: EMAIL_FROM,
          to: u.email,
          subject,
          html: body_html.replace(/\{\{name\}\}/g, u.display_name || ''),
        }))
      );
      results.forEach((r, k) => {
        const to = batch[k].email;
        // See services/email-result.js — a fulfilled promise is not a sent mail.
        const outcome = classifySendResult(r);
        if (outcome.ok) {
          sent++;
          if (outcome.id) accepted.push({ to, id: outcome.id });
        } else {
          failed++;
          if (failures.length < 50) failures.push({ to, error: outcome.error });
        }
      });
    }

    // Log event
    await sbAdmin.from('subscription_events').insert({
      user_id: null, event_type: 'bulk_email_sent', provider: 'resend',
      payload: {
        target: wanted ? 'recipients' : target,
        subject, sent, failed, total: emails.length,
        ...(wanted ? { requested: wanted.length, notFound } : {}),
        ...(failures.length ? { failures } : {}),
        // Message ids are what you quote to Resend when chasing a delivery;
        // only worth storing for a send small enough to care about one by one.
        ...(accepted.length && accepted.length <= 20 ? { accepted } : {}),
      },
    });

    console.log(`[Email] Bulk sent: ${sent} ok, ${failed} failed (target: ${wanted ? wanted.length + ' explicit recipients' : target})`);
    if (notFound.length) console.warn('[Email] no account for:', notFound.join(', '));
    for (const f of failures) console.warn(`[Email] rejected ${f.to}: ${f.error}`);
    res.json({ ok: true, sent, failed, total: emails.length, notFound, failures });
  } catch (e) {
    console.error('[Email] Send error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Recent bulk sends. The result used to live only in a toast that vanished on
// reload, so "did that actually go out?" had no answer after the fact.
//
// `sent` here means Resend ACCEPTED the message for delivery, not that it
// landed in an inbox. A later bounce or spam placement is not visible from this
// endpoint — that needs Resend's own dashboard or its webhooks. The admin page
// says so rather than implying more than we know.
app.get('/api/admin/email-log', async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const { data, error } = await sbAdmin.from('subscription_events')
      .select('created_at, payload')
      .eq('event_type', 'bulk_email_sent')
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) throw error;
    res.json({ log: (data || []).map(r => ({ created_at: r.created_at, ...(r.payload || {}) })) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Send welcome email (server-side, called after signup)
app.post('/api/email/welcome', async (req, res) => {
  if (!resend || !sbAdmin) return res.status(501).json({ error: 'not configured' });
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id required' });

  try {
    const { data: profile } = await sbAdmin.from('profiles').select('email, display_name').eq('id', user_id).single();
    if (!profile?.email) return res.status(404).json({ error: 'User not found' });

    await resend.emails.send({
      from: EMAIL_FROM,
      to: profile.email,
      subject: '5DO에 오신 것을 환영합니다! 🎵',
      html: `
        <div style="max-width:520px;margin:0 auto;font-family:-apple-system,sans-serif;color:#333;padding:20px">
          <h1 style="color:#7C5CFC;font-size:24px">5DO에 오신 것을 환영합니다!</h1>
          <p>안녕하세요 ${profile.display_name || ''}님,</p>
          <p>5DO는 치유 주파수, 가이드 명상, AI 영혼 분석을 제공하는 사운드 힐링 플랫폼입니다.</p>
          <h3 style="color:#3ECFCF">무료로 이용 가능한 기능:</h3>
          <ul>
            <li>4개 카테고리 치유 주파수 (Divine Tunes, 차크라, 크리스탈, 화이트노이즈)</li>
            <li>가이드 명상 (심호흡, 바디스캔, 차크라 활성화, CE-5)</li>
            <li>주파수 생성기 기본 모드</li>
          </ul>
          <h3 style="color:#7C5CFC">Pro로 업그레이드하면:</h3>
          <ul>
            <li>전체 라이브러리 150+ 트랙</li>
            <li>소울 코드 AI 영혼 분석</li>
            <li>생성기 풀 기능 (바이노럴, 하모닉스)</li>
          </ul>
          <a href="https://5do.app" style="display:inline-block;padding:12px 28px;background:#7C5CFC;color:#fff;border-radius:10px;text-decoration:none;font-weight:600;margin-top:12px">5DO 시작하기</a>
          <p style="font-size:12px;color:#999;margin-top:32px">5DO — 5th Density Oscillator<br>주식회사 스피닛 (SPINIT)</p>
        </div>`,
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('[Email] Welcome error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Send Pro upgrade thank you email
// Helper: send Pro welcome email (used internally + via endpoint)
async function _sendProWelcomeEmail(user_id) {
  if (!resend || !sbAdmin) return;
  try {
    const { data: profile } = await sbAdmin.from('profiles').select('email, display_name').eq('id', user_id).single();
    if (!profile?.email) return;
    await resend.emails.send({
      from: EMAIL_FROM,
      to: profile.email,
      subject: '5DO Pro에 오신 것을 환영합니다! ✦',
      html: `
        <div style="max-width:520px;margin:0 auto;font-family:-apple-system,sans-serif;color:#333;padding:20px">
          <h1 style="color:#7C5CFC;font-size:24px">✦ 5DO Pro 멤버가 되셨습니다!</h1>
          <p>안녕하세요 ${profile.display_name || ''}님,</p>
          <p>5DO Pro 결제가 완료되었습니다. 이제 모든 기능을 자유롭게 이용할 수 있습니다.</p>
          <h3 style="color:#3ECFCF">잠금 해제된 기능:</h3>
          <ul>
            <li>✅ 전체 라이브러리 150+ 트랙</li>
            <li>✅ 소울 코드 AI 영혼 분석</li>
            <li>✅ 주파수 생성기 풀 기능 (바이노럴/듀얼톤/하모닉스)</li>
            <li>✅ WAV 내보내기</li>
            <li>✅ QTX 출력 모드</li>
            <li>✅ 무제한 프리셋 & 플레이리스트</li>
          </ul>
          <a href="https://5do.app" style="display:inline-block;padding:12px 28px;background:linear-gradient(135deg,#7C5CFC,#3ECFCF);color:#fff;border-radius:10px;text-decoration:none;font-weight:600;margin-top:12px">5DO 열기</a>
          <p style="font-size:12px;color:#999;margin-top:32px">5DO — 5th Density Oscillator<br>주식회사 스피닛 (SPINIT)</p>
        </div>`,
    });
    console.log(`[Email] Pro welcome sent to ${profile.email}`);
  } catch (e) {
    console.error('[Email] Pro welcome error:', e.message);
  }
}

app.post('/api/email/pro-welcome', async (req, res) => {
  if (!resend || !sbAdmin) return res.status(501).json({ error: 'not configured' });
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id required' });
  try {
    await _sendProWelcomeEmail(user_id);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Delete user (admin)
app.post('/api/admin/delete-user', async (req, res) => {
  if (!checkAdmin(req, res)) return;
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'email required' });

  try {
    // Find user
    const { data: { users }, error: listErr } = await sbAdmin.auth.admin.listUsers();
    const user = users?.find(u => u.email === email);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Delete related data first
    await sbAdmin.from('subscription_events').delete().eq('user_id', user.id);
    await sbAdmin.from('coupon_codes').update({ used_by: null, used_at: null }).eq('used_by', user.id);
    await sbAdmin.from('profiles').delete().eq('id', user.id);

    // Delete auth user
    const { error: delErr } = await sbAdmin.auth.admin.deleteUser(user.id);
    if (delErr) throw delErr;

    console.log(`[Admin] Deleted user: ${email} (${user.id})`);
    res.json({ ok: true, message: `${email} 삭제 완료` });
  } catch (e) {
    console.error('[Admin] Delete user error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Coupon Code Endpoints ───

// Generate coupon codes (admin only)
app.post('/api/coupon/generate', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  const adminKey = req.headers['x-admin-key'];
  if (!adminKey || adminKey !== process.env.ADMIN_GRANT_KEY) return res.status(403).json({ error: 'Unauthorized' });

  const count = Math.min(parseInt(req.body.count) || 1, 100);
  const type = req.body.type || 'lifetime_pro';
  const codes = [];
  for (let i = 0; i < count; i++) {
    const rand = Array.from(crypto.randomBytes(6)).map(b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
    codes.push({ code: '5DO-' + rand.slice(0, 4) + '-' + rand.slice(4, 8), type });
  }
  const { error } = await sbAdmin.from('coupon_codes').insert(codes);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true, codes: codes.map(c => c.code) });
});

// Redeem coupon code (user-facing)
app.post('/api/coupon/redeem', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  const { code, user_id } = req.body;
  if (!code || !user_id) return res.status(400).json({ error: 'code and user_id required' });

  try {
    // Find unused coupon
    const { data: coupon } = await sbAdmin.from('coupon_codes')
      .select('*').eq('code', code.trim().toUpperCase()).is('used_by', null).single();
    if (!coupon) return res.status(400).json({ error: 'INVALID_CODE' });

    // Mark coupon as used
    const { data: updated, error: updateErr } = await sbAdmin.from('coupon_codes')
      .update({ used_by: user_id, used_at: new Date().toISOString() })
      .eq('id', coupon.id).is('used_by', null).select();
    if (updateErr || !updated?.length) return res.status(400).json({ error: 'ALREADY_USED' });

    // Grant lifetime Pro
    await sbAdmin.from('profiles').update({
      tier: 'pro', subscription_status: 'lifetime', tier_source: 'coupon',
      current_period_end: null,
    }).eq('id', user_id);

    await sbAdmin.from('subscription_events').insert({
      user_id, event_type: 'coupon_redeemed', provider: 'coupon',
      payload: { code: coupon.code, type: coupon.type },
    });

    console.log(`[Coupon] Redeemed: ${coupon.code} → ${user_id} (lifetime pro)`);

    // Auto-send Pro welcome email
    _sendProWelcomeEmail(user_id).catch(() => {});

    res.json({ ok: true, tier: 'pro', status: 'lifetime' });
  } catch (e) {
    console.error('[Coupon] Redeem error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Referral System ───
// Two-sided free-Pro-days rewards. Codes are per-user; a referral qualifies
// (and pays out) only when the referred user makes their FIRST paid conversion.

const REFERRAL_REFERRER_DAYS = 30;
const REFERRAL_REFERRED_DAYS = 14;

function _genRefCode() {
  // Unambiguous alphabet (no O/0/I/1/L) — safe to read aloud / share.
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}

async function _ensureReferralCode(userId) {
  const { data: prof } = await sbAdmin.from('profiles').select('referral_code').eq('id', userId).single();
  if (prof && prof.referral_code) return prof.referral_code;
  for (let i = 0; i < 6; i++) {
    const code = _genRefCode();
    const { error } = await sbAdmin.from('profiles')
      .update({ referral_code: code }).eq('id', userId).is('referral_code', null);
    if (!error) {
      const { data } = await sbAdmin.from('profiles').select('referral_code').eq('id', userId).single();
      if (data && data.referral_code) return data.referral_code;
    }
  }
  throw new Error('could not allocate referral code');
}

// Add `days` of Pro to a user. Existing subscribers just get their period_end
// pushed out (= free days / delayed next charge); free users get a 'promo'
// grant that expires at the new date. Lifetime users are left untouched.
async function _addProDays(userId, days) {
  const { data: p } = await sbAdmin.from('profiles')
    .select('tier, subscription_status, current_period_end').eq('id', userId).single();
  if (!p) return;
  if (p.subscription_status === 'lifetime') return;
  const now = Date.now();
  const base = (p.current_period_end && new Date(p.current_period_end).getTime() > now)
    ? new Date(p.current_period_end).getTime() : now;
  const newEnd = new Date(base + days * 86400000).toISOString();
  const update = { current_period_end: newEnd };
  const alreadyPro = p.tier === 'pro' && (p.subscription_status === 'active' || p.subscription_status === 'canceled' || p.subscription_status === 'promo');
  if (!alreadyPro) {
    update.tier = 'pro';
    update.subscription_status = 'promo';
    update.tier_source = 'referral';
  }
  await sbAdmin.from('profiles').update(update).eq('id', userId);
}

// Called from every paid-conversion path (Toss now; Paddle webhook later).
// Idempotent: the pending→qualified status flip guards against double payout.
async function _grantReferralOnConversion(referredUserId) {
  if (!sbAdmin) return;
  try {
    const { data: ref } = await sbAdmin.from('referrals')
      .select('id, referrer_id, referred_id').eq('referred_id', referredUserId).eq('status', 'pending').single();
    if (!ref) return;
    const { data: upd } = await sbAdmin.from('referrals')
      .update({ status: 'qualified', qualified_at: new Date().toISOString(),
        reward_referrer_days: REFERRAL_REFERRER_DAYS, reward_referred_days: REFERRAL_REFERRED_DAYS })
      .eq('id', ref.id).eq('status', 'pending').select();
    if (!upd || upd.length === 0) return; // already qualified by a concurrent call
    await _addProDays(ref.referred_id, REFERRAL_REFERRED_DAYS);
    await _addProDays(ref.referrer_id, REFERRAL_REFERRER_DAYS);
    await sbAdmin.from('subscription_events').insert([
      { user_id: ref.referred_id, event_type: 'referral_bonus_referred', provider: 'referral', payload: { days: REFERRAL_REFERRED_DAYS, referrer: ref.referrer_id } },
      { user_id: ref.referrer_id, event_type: 'referral_bonus_referrer', provider: 'referral', payload: { days: REFERRAL_REFERRER_DAYS, referred: ref.referred_id } },
    ]);
    console.log(`[Referral] qualified: referrer ${ref.referrer_id} +${REFERRAL_REFERRER_DAYS}d, referred ${ref.referred_id} +${REFERRAL_REFERRED_DAYS}d`);
  } catch (e) {
    console.error('[Referral] grant error:', e.message);
  }
}

// User's own referral code, link, and stats.
app.get('/api/referral/me', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'not configured' });
  const userId = req.query.user_id;
  if (!userId) return res.status(400).json({ error: 'user_id required' });
  try {
    const code = await _ensureReferralCode(userId);
    const { data: rows } = await sbAdmin.from('referrals')
      .select('status, reward_referrer_days').eq('referrer_id', userId);
    const list = rows || [];
    res.json({
      code,
      // Use the www host (the canonical origin — the apex 307-redirects to it),
      // so shared links resolve in one hop and keep ?ref intact.
      link: 'https://www.5do.app/?ref=' + code,
      invited: list.length,
      qualified: list.filter(r => r.status === 'qualified').length,
      daysEarned: list.reduce((s, r) => s + (r.reward_referrer_days || 0), 0),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Bind a new signup to the referrer's code. Guarded: one-time, new accounts
// only (<30 min old), no self-referral, valid code.
app.post('/api/referral/attribute', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'not configured' });
  const { user_id, ref_code } = req.body || {};
  if (!user_id || !ref_code) return res.status(400).json({ error: 'missing' });
  try {
    const { data: me } = await sbAdmin.from('profiles').select('referred_by').eq('id', user_id).single();
    if (!me) return res.json({ ok: false, reason: 'no_profile' });
    if (me.referred_by) return res.json({ ok: false, reason: 'already_attributed' });

    const { data: au } = await sbAdmin.auth.admin.getUserById(user_id);
    const createdAt = au && au.user && au.user.created_at ? new Date(au.user.created_at).getTime() : 0;
    if (!createdAt || (Date.now() - createdAt) > 1800000) return res.json({ ok: false, reason: 'account_too_old' });

    const { data: referrer } = await sbAdmin.from('profiles')
      .select('id').eq('referral_code', String(ref_code).toUpperCase()).single();
    if (!referrer) return res.json({ ok: false, reason: 'invalid_code' });
    if (referrer.id === user_id) return res.json({ ok: false, reason: 'self' });

    await sbAdmin.from('profiles').update({ referred_by: referrer.id }).eq('id', user_id);
    await sbAdmin.from('referrals').insert({ referrer_id: referrer.id, referred_id: user_id, status: 'pending' });
    res.json({ ok: true });
  } catch (e) {
    res.json({ ok: false, reason: 'error', detail: e.message });
  }
});

// ─── 72-hour free trial ───
// Stamps trial_started_at exactly once (server-side, only if null) and returns
// it. Called on profile load for free users so the trial clock is authoritative
// and can't be reset by clearing localStorage.
app.post('/api/trial/start', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'not configured' });
  const { user_id } = req.body || {};
  if (!user_id) return res.status(400).json({ error: 'user_id required' });
  try {
    const { data: prof } = await sbAdmin.from('profiles')
      .select('trial_started_at, tier, subscription_status').eq('id', user_id).single();
    if (!prof) return res.status(404).json({ error: 'no profile' });
    // Never start a trial for paid/lifetime users.
    if (prof.tier === 'pro' || prof.subscription_status === 'lifetime') {
      return res.json({ trial_started_at: prof.trial_started_at || null, pro: true });
    }
    let started = prof.trial_started_at;
    if (!started) {
      started = new Date().toISOString();
      // Only set when still null (guards against a concurrent double-stamp).
      await sbAdmin.from('profiles').update({ trial_started_at: started })
        .eq('id', user_id).is('trial_started_at', null);
      const { data: after } = await sbAdmin.from('profiles')
        .select('trial_started_at').eq('id', user_id).single();
      started = after?.trial_started_at || started;
    }
    res.json({ trial_started_at: started });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Natal chart reading ───
//
// The same endpoints serve two products, and they are entitled differently:
//
//   5DO (Soul Code sub-tab)  a Pro subscription covers every chart
//   5DOracle (5doracle.com)  one chart in one language is bought at a time
//
// Which rule applies is decided by the Host, because that is what actually
// distinguishes the two front ends. It is not a security boundary and does not
// need to be: forging a Host only changes *which* grant is demanded, and neither
// product's grant satisfies the other's check. Whichever way a request is bent,
// it still needs a real subscription or a real purchase.

// Identity only. Answers the request and returns null if there is no valid
// session; never looks at what the user is allowed to do.
async function natalIdentity(req, res) {
  if (!sbAdmin) { res.status(501).json({ error: 'not configured' }); return null; }
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!bearer) { res.status(401).json({ error: 'auth required' }); return null; }
  try {
    const { data, error } = await sbAdmin.auth.getUser(bearer);
    if (error || !data?.user) { res.status(401).json({ error: 'invalid session' }); return null; }
    return data.user.id;
  } catch (_) {
    res.status(401).json({ error: 'invalid session' }); return null;
  }
}

// 5DO's rule: an effective Pro subscription via isProEffective() — the same
// helper the client's SUB.isPro() mirrors, so gate and UI agree by construction
// — or an open 72-hour trial, which includes exactly one reading.
//
// The trial used to be excluded here because a reading costs real money per
// section. It is included now, metered to one chart in one language, on the
// view that a trialist reading their own chart is worth the spend. The ceiling
// is what makes that affordable, so it is enforced here rather than in the UI.
//
// `scope: 'own'` is reading back your own list, which costs nothing and needs no
// meter. A lapsed subscriber still gets nothing, trial or not: their stamp is
// long outside its window.
async function natalProGrant(userId, req, res, { scope = 'reading' } = {}) {
  const { data: prof } = await sbAdmin.from('profiles')
    .select('tier, subscription_status, current_period_end, trial_started_at').eq('id', userId).single();
  if (!prof) { res.status(404).json({ error: 'no profile' }); return null; }
  if (isProEffective(prof.tier, prof.subscription_status, prof.current_period_end)) return userId;

  const trial = trialWindow(prof.trial_started_at);
  if (!trial.active) {
    res.status(403).json({ error: 'subscription required', code: 'not_granted' }); return null;
  }
  if (scope === 'own') return userId;

  const chartKey = normalizeChartKey(req.body?.chartKey || req.query.chart_key);
  const lang = String(req.body?.lang || req.query.lang || '');
  if (!chartKey || (lang !== 'ko' && lang !== 'en')) {
    res.status(400).json({ error: 'chart_key and lang required' }); return null;
  }

  // Every (chart, language) this account already has sections for. Continuing
  // one is always allowed — a reading is fourteen requests, and cutting a
  // trialist off halfway would be worse than not offering it at all.
  const { data: used } = await sbAdmin.from('natal_readings')
    .select('chart_key, lang').eq('user_id', userId);
  const pairs = [...new Set((used || []).map((r) => r.chart_key + '|' + r.lang))];
  if (!trialAllowsReading(pairs, chartKey, lang)) {
    res.status(403).json({
      error: 'the trial includes one reading', code: 'trial_reading_limit',
      limit: TRIAL_READING_LIMIT, used: pairs.length, trialEndsAt: trial.endsAt,
    });
    return null;
  }

  // Deep mode is Opus and several times the price. Read by the reading handler,
  // which forces `deep` off for a trial regardless of what the client asked.
  req._natalTrial = true;
  return userId;
}

// 5DOracle's rule: this exact chart in this exact language has been paid for.
async function natalPurchaseGrant(userId, req, res) {
  const chartKey = normalizeChartKey(req.body?.chartKey || req.query.chart_key);
  const lang = String(req.body?.lang || req.query.lang || '');
  if (!chartKey || (lang !== 'ko' && lang !== 'en')) {
    res.status(400).json({ error: 'chart_key and lang required' }); return null;
  }
  const { data } = await sbAdmin.from('natal_entitlements')
    .select('id').eq('user_id', userId).eq('chart_key', chartKey).eq('lang', lang).maybeSingle();
  if (!data) {
    res.status(403).json({ error: 'purchase required', code: 'not_granted' }); return null;
  }
  return userId;
}

/**
 * Identity plus whichever product's entitlement rule applies.
 *
 * `scope: 'own'` is for reading back what you already have — your own chart list.
 * On 5DOracle that needs a session and nothing more; on 5DO it keeps demanding a
 * subscription, exactly as before, because loosening that would quietly hand
 * lapsed subscribers back their saved readings.
 */
async function natalAuth(req, res, { scope = 'reading' } = {}) {
  const userId = await natalIdentity(req, res);
  if (!userId) return null;
  if (isNatalHost(req)) {
    if (scope === 'own') return userId;
    return await natalPurchaseGrant(userId, req, res);
  }
  return await natalProGrant(userId, req, res, { scope });
}

// Cached sections for one chart in one language, plus that chart's metadata.
// A birth chart never changes, so a saved reading is served from here forever
// and a re-opened chart costs nothing.
app.get('/api/natal/cache', async (req, res) => {
  const userId = await natalAuth(req, res); if (!userId) return;
  const chartKey = normalizeChartKey(req.query.chart_key);
  const lang = String(req.query.lang || '');
  if (!chartKey || (lang !== 'ko' && lang !== 'en')) {
    return res.status(400).json({ error: 'chart_key and lang required' });
  }
  try {
    const { data: rows } = await sbAdmin.from('natal_readings')
      .select('section, body').eq('user_id', userId).eq('chart_key', chartKey).eq('lang', lang);
    const { data: chart } = await sbAdmin.from('natal_charts')
      .select('label, timing_at, created_at').eq('user_id', userId).eq('chart_key', chartKey).maybeSingle();
    const sections = {};
    for (const r of rows || []) sections[r.section] = r.body;
    res.json({ sections, chart: chart || null, timing: timingCooldown(chart?.timing_at || null) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// The user's charts. Drives the "3 of 3 used" UI; the cap itself is enforced by
// a trigger on the table as well as here.
app.get('/api/natal/charts', async (req, res) => {
  const userId = await natalAuth(req, res, { scope: 'own' }); if (!userId) return;
  try {
    const { data } = await sbAdmin.from('natal_charts')
      .select('chart_key, label, timing_at, created_at, last_opened_at')
      .eq('user_id', userId).order('last_opened_at', { ascending: false });
    // The three-chart cap bounds what one subscription may spend. Bought charts
    // pay for themselves, so on 5DOracle there is no cap to report.
    res.json({ charts: data || [], limit: isNatalHost(req) ? null : MAX_CHARTS_PER_USER });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Free a slot. Cascades to that chart's cached sections, so deleting and
// recreating the same chart means paying for it again — the UI should say so.
app.delete('/api/natal/charts', async (req, res) => {
  const userId = await natalAuth(req, res, { scope: 'own' }); if (!userId) return;
  const chartKey = normalizeChartKey(req.query.chart_key);
  if (!chartKey) return res.status(400).json({ error: 'chart_key required' });
  try {
    await sbAdmin.from('natal_readings').delete().eq('user_id', userId).eq('chart_key', chartKey);
    await sbAdmin.from('natal_charts').delete().eq('user_id', userId).eq('chart_key', chartKey);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// What this user has bought, as `${chart_key}|${lang}` keys.
//
// Prefetched by the standalone app so it can answer "is the chart on screen paid
// for?" without a round trip per chart — the reading UI needs that answer
// synchronously, while it is rendering.
app.get('/api/natal/entitlements', async (req, res) => {
  const userId = await natalAuth(req, res, { scope: 'own' }); if (!userId) return;
  try {
    const { data } = await sbAdmin.from('natal_entitlements')
      .select('chart_key, lang, deep, created_at')
      .eq('user_id', userId).order('created_at', { ascending: false });
    const owned = (data || []).map((r) => r.chart_key + '|' + r.lang);
    res.json({ owned, entitlements: data || [] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Stream one section of a reading, then cache it.
//
// The endpoint is gated server-side because the sub-app's /api/analyze proxy
// takes no auth: a UI-only gate would leave a paid model call open to anyone
// who found the URL, and a full reading is ~14 sections.
//
// The generated text is persisted here, at stream end, rather than by a client
// callback. The server already has the text as it passes through, and a client
// that could write the cache could write anything into it.
app.post('/api/natal/reading', async (req, res) => {
  const userId = await natalAuth(req, res); if (!userId) return;
  if (!process.env.ANTHROPIC_API_KEY) return res.status(501).json({ error: 'Claude not configured' });

  const { prompt, deep, label } = req.body || {};
  let target, body;
  try {
    target = validateReadingTarget(req.body || {});
    // A trial never gets Opus: it is several times the price, and the whole
    // reason the trial is affordable is that its ceiling is one Sonnet reading.
    body = buildReadingRequest({ prompt, deep: !!deep && !req._natalTrial });
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const { chartKey, section, lang } = target;

  // Serve a cached section instead of regenerating. Section 14 is the one that
  // may legitimately be asked for again, so it skips the cache on request.
  const regenTiming = section === TIMING_SECTION && !!req.body.regenerate;
  if (!regenTiming) {
    const { data: hit } = await sbAdmin.from('natal_readings')
      .select('body').eq('user_id', userId).eq('chart_key', chartKey)
      .eq('lang', lang).eq('section', section).maybeSingle();
    if (hit?.body) return res.json({ cached: true, text: hit.body });
  }

  // Register the chart, which is where the per-user cap bites.
  let chart;
  try {
    const { data: existing } = await sbAdmin.from('natal_charts')
      .select('chart_key, timing_at').eq('user_id', userId).eq('chart_key', chartKey).maybeSingle();
    if (existing) {
      chart = existing;
      await sbAdmin.from('natal_charts').update({ last_opened_at: new Date().toISOString() })
        .eq('user_id', userId).eq('chart_key', chartKey);
    } else {
      const { data: made, error } = await sbAdmin.from('natal_charts')
        .insert({ user_id: userId, chart_key: chartKey, label: (label || '').slice(0, 80) || null })
        .select('chart_key, timing_at').single();
      if (error) {
        // The trigger raises when the user already holds MAX_CHARTS_PER_USER.
        if (/chart limit/i.test(error.message || '')) {
          return res.status(403).json({ error: 'chart limit reached', code: 'chart_limit', limit: MAX_CHARTS_PER_USER });
        }
        throw error;
      }
      chart = made;
    }
  } catch (e) {
    console.warn('[natal] chart register failed', e.message);
    return res.status(500).json({ error: 'could not register chart' });
  }

  // Section 14 tracks moving time (profection, transits, progressions), so it
  // is the only one that may be regenerated — manually, once every 30 days.
  if (regenTiming) {
    const cool = timingCooldown(chart.timing_at);
    if (!cool.allowed) {
      return res.status(429).json({
        error: 'timing recently regenerated', code: 'timing_cooldown',
        availableAt: cool.availableAt, daysLeft: cool.daysLeft,
      });
    }
  }

  // Abort upstream if the listener goes away (tab closed, section cancelled) so
  // we stop paying for tokens nobody will read.
  const upstream = new AbortController();
  res.on('close', () => upstream.abort());

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: upstream.signal,
    });

    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      console.warn('[natal] upstream', r.status, detail.slice(0, 300));
      const code = r.status === 429 ? 'rate_limited' : 'upstream_error';
      return res.status(r.status === 429 ? 429 : 502).json({ error: 'reading failed', code });
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
    const filter = createSSEFilter();
    const decoder = new TextDecoder();
    let text = '';
    let stopReason = null;

    for await (const chunk of r.body) {
      for (const ev of filter(decoder.decode(chunk, { stream: true }))) {
        if (ev.type === 'text') text += ev.text;
        else if (ev.type === 'done') stopReason = ev.stopReason;
        send(ev);
      }
    }

    // Cache only a section that actually finished. A refusal arrives as HTTP 200
    // with stop_reason 'refusal', and caching that would make it permanent.
    if (text.trim() && stopReason !== 'refusal') {
      const now = new Date().toISOString();
      const { error: saveErr } = await sbAdmin.from('natal_readings').upsert({
        user_id: userId, chart_key: chartKey, lang, section,
        body: text, model: body.model, updated_at: now,
      }, { onConflict: 'user_id,chart_key,lang,section' });
      if (saveErr) console.warn('[natal] cache write failed', saveErr.message);
      if (section === TIMING_SECTION) {
        await sbAdmin.from('natal_charts').update({ timing_at: now })
          .eq('user_id', userId).eq('chart_key', chartKey);
      }
    }
    send({ type: 'end' });
    res.end();
  } catch (e) {
    if (upstream.signal.aborted) return;           // client hung up; nothing to report
    console.warn('[natal] stream failed', e.message);
    if (res.headersSent) { try { res.write('data: ' + JSON.stringify({ type: 'error', message: 'stream failed' }) + '\n\n'); } catch (_) {} res.end(); }
    else res.status(500).json({ error: 'reading failed' });
  }
});

// ─── Toss Payments Billing Endpoints ───

const TOSS_SECRET = process.env.TOSS_SECRET_KEY;
const TOSS_API = 'https://api.tosspayments.com/v1';

function tossAuth() {
  return 'Basic ' + Buffer.from(TOSS_SECRET + ':').toString('base64');
}

// Billing auth success callback — issue billing key + first charge
app.get('/api/toss/billing-success', async (req, res) => {
  console.log('[Toss] billing-success called. TOSS_SECRET:', !!TOSS_SECRET, 'sbAdmin:', !!sbAdmin);
  console.log('[Toss] query:', JSON.stringify(req.query));
  if (!TOSS_SECRET || !sbAdmin) {
    console.error('[Toss] Missing config — TOSS_SECRET:', !!TOSS_SECRET, 'sbAdmin:', !!sbAdmin);
    return res.redirect('/5do.html?sub=cancel');
  }
  const { authKey, customerKey, interval, userId } = req.query;
  // `amount` and `orderName` are intentionally NOT read from req.query — they
  // are derived server-side from `interval` to prevent price-tampering via a
  // hand-edited Toss redirect URL (see services/pricing.js).

  try {
    // Verify the customerKey Toss handed back matches the userId claimed in
    // the URL. Without this, a tampered userId could redirect the Pro
    // entitlement to a different account.
    if (!userId || !customerKey || customerKey !== customerKeyFor(userId)) {
      console.error('[Toss] customerKey/userId mismatch', { customerKey, userId });
      return res.redirect('/5do.html?sub=cancel&error=identity_mismatch');
    }

    // Compute the canonical price for this interval. Throws on invalid interval.
    const { amount, orderName } = computeProPrice(interval);

    // 1. Issue billing key
    const issueRes = await fetch(TOSS_API + '/billing/authorizations/issue', {
      method: 'POST',
      headers: { 'Authorization': tossAuth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ authKey, customerKey }),
    });
    const issueData = await issueRes.json();
    if (!issueRes.ok) throw new Error(issueData.message || 'Billing key issue failed');

    const billingKey = issueData.billingKey;
    const cardInfo = issueData.card || {};

    // 2. Store billing key in profile
    await sbAdmin.from('profiles').update({
      toss_customer_key: customerKey,
      toss_billing_key: billingKey,
      toss_card_info: `${cardInfo.issuerCode || ''} ${cardInfo.number || ''}`.trim(),
      toss_interval: interval,
      tier_source: 'toss',
    }).eq('id', userId);

    // 3. First charge
    const orderId = 'order_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
    const chargeRes = await fetch(TOSS_API + '/billing/' + billingKey, {
      method: 'POST',
      headers: { 'Authorization': tossAuth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerKey,
        amount,
        orderId,
        orderName,
        customerEmail: '',
      }),
    });
    const chargeData = await chargeRes.json();
    if (!chargeRes.ok) throw new Error(chargeData.message || 'Charge failed');

    // 4. Update profile to Pro
    const periodEnd = new Date();
    if (interval === 'yearly') {
      periodEnd.setFullYear(periodEnd.getFullYear() + 1);
    } else {
      periodEnd.setMonth(periodEnd.getMonth() + 1);
    }

    await sbAdmin.from('profiles').update({
      tier: 'pro',
      subscription_status: 'active',
      subscription_id: chargeData.paymentKey,
      current_period_end: periodEnd.toISOString(),
    }).eq('id', userId);

    await sbAdmin.from('subscription_events').insert({
      user_id: userId,
      event_type: 'toss_billing_started',
      provider: 'toss',
      payload: { billingKey, orderId, amount, interval, paymentKey: chargeData.paymentKey },
    });

    console.log(`[Toss] Billing started: ${userId} → Pro (${interval}, ₩${amount})`);

    // Auto-send Pro welcome email
    _sendProWelcomeEmail(userId).catch(() => {});
    // Pay out any pending referral for this first paid conversion.
    _grantReferralOnConversion(userId).catch(() => {});

    res.redirect('/5do.html?sub=success');
  } catch (e) {
    console.error('[Toss] Billing error:', e.message);
    res.redirect('/5do.html?sub=cancel&error=' + encodeURIComponent(e.message));
  }
});

// One-time payment success (간편결제 — 카카오페이/네이버페이/토스페이/카드)
app.get('/api/toss/payment-success', async (req, res) => {
  console.log('[Toss] payment-success called');
  if (!TOSS_SECRET || !sbAdmin) return res.redirect('/5do.html?sub=cancel');
  const { paymentKey, orderId, amount, interval, userId } = req.query;

  // The granted period must follow the money, not the query string.
  //
  // Unlike billing-success — which derives the amount from `interval` and so
  // cannot be tampered with — this handler took both from the redirect URL and
  // never compared them. Editing `interval=yearly` on the way back from a
  // monthly payment granted a year for a month's price.
  //
  // So the interval is decided by what Toss confirms was actually paid. An
  // amount matching neither price is refused rather than guessed at.
  let paidInterval = null;
  try {
    const paid = parseInt(amount, 10);
    for (const iv of ['monthly', 'yearly']) {
      if (computeProPrice(iv).amount === paid) { paidInterval = iv; break; }
    }
  } catch (_) {}
  if (!paidInterval) {
    console.warn('[Toss] payment-success: amount', amount, 'matches no price; interval claimed', interval);
    return res.redirect('/5do.html?sub=cancel&error=' + encodeURIComponent('amount mismatch'));
  }
  if (interval && interval !== paidInterval) {
    console.warn('[Toss] payment-success: claimed interval', interval, 'but paid', paidInterval, '- using paid');
  }

  try {
    // Confirm payment
    const confirmRes = await fetch(TOSS_API + '/payments/confirm', {
      method: 'POST',
      headers: { 'Authorization': tossAuth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentKey, orderId, amount: parseInt(amount) }),
    });
    const confirmData = await confirmRes.json();
    if (!confirmRes.ok) throw new Error(confirmData.message || 'Payment confirm failed');

    // Update profile to Pro
    const periodEnd = new Date();
    if (paidInterval === 'yearly') {
      periodEnd.setFullYear(periodEnd.getFullYear() + 1);
    } else {
      periodEnd.setMonth(periodEnd.getMonth() + 1);
    }

    const payMethod = confirmData.method || 'card';
    const easyPay = confirmData.easyPay?.provider || '';

    if (userId) {
      await sbAdmin.from('profiles').update({
        tier: 'pro',
        subscription_status: 'active',
        subscription_id: paymentKey,
        current_period_end: periodEnd.toISOString(),
        tier_source: easyPay ? 'toss_' + easyPay.toLowerCase() : 'toss_card',
      }).eq('id', userId);

      await sbAdmin.from('subscription_events').insert({
        user_id: userId,
        event_type: 'toss_payment_completed',
        provider: 'toss',
        payload: { paymentKey, orderId, amount: parseInt(amount), interval: paidInterval, method: payMethod, easyPay },
      });
    }

    console.log(`[Toss] Payment completed: ${userId} → Pro (${paidInterval}, ₩${amount}, ${easyPay || payMethod})`);

    // Auto-send Pro welcome email
    if (userId) {
      _sendProWelcomeEmail(userId).catch(() => {});
      // Pay out any pending referral for this first paid conversion.
      _grantReferralOnConversion(userId).catch(() => {});
    }

    res.redirect('/5do.html?sub=success');
  } catch (e) {
    console.error('[Toss] Payment error:', e.message);
    res.redirect('/5do.html?sub=cancel&error=' + encodeURIComponent(e.message));
  }
});

// Cancel subscription
// Caller from the token, not the body — an unauthenticated caller who learned a
// subscriber's UUID could cancel their subscription, and because access runs to
// period end the victim would not notice until it lapsed.
app.post('/api/toss/cancel', async (req, res) => {
  if (!sbAdmin) return res.status(501).json({ error: 'DB not configured' });
  try {
    const user_id = await userIdFromRequest(req);
    if (!user_id) return res.status(401).json({ error: 'auth required' });

    const { data: profile } = await sbAdmin.from('profiles').select('subscription_status, current_period_end').eq('id', user_id).single();
    if (!profile) return res.status(404).json({ error: 'User not found' });

    // Don't cancel lifetime users
    if (profile.subscription_status === 'lifetime') {
      return res.json({ ok: false, error: 'Lifetime membership cannot be cancelled' });
    }

    // Set status to canceled — user keeps access until period end
    await sbAdmin.from('profiles').update({
      subscription_status: 'canceled',
      // Keep current_period_end so they can use until it expires
    }).eq('id', user_id);

    await sbAdmin.from('subscription_events').insert({
      user_id, event_type: 'subscription_canceled', provider: 'toss',
      payload: { canceled_at: new Date().toISOString(), period_end: profile.current_period_end },
    });

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Cron-compatible: Renew all due Toss subscriptions
app.post('/api/toss/renew', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!adminKey || adminKey !== process.env.ADMIN_GRANT_KEY) return res.status(403).json({ error: 'Unauthorized' });
  if (!TOSS_SECRET || !sbAdmin) return res.status(501).json({ error: 'Not configured' });

  try {
    const now = new Date().toISOString();
    // Find active toss subscriptions that are due for renewal
    const { data: dueProfiles } = await sbAdmin.from('profiles')
      .select('id, toss_billing_key, toss_customer_key, toss_interval, current_period_end, email')
      .eq('tier_source', 'toss')
      .eq('subscription_status', 'active')
      .lt('current_period_end', now);

    if (!dueProfiles || dueProfiles.length === 0) {
      return res.json({ ok: true, renewed: 0, message: 'No due subscriptions' });
    }

    let renewed = 0, failed = 0;
    for (const p of dueProfiles) {
      if (!p.toss_billing_key) { failed++; continue; }

      const earlyBird = false; // Early bird only for first signup
      const interval = p.toss_interval || 'monthly';
      // Same numbers as renewalAmount(interval) in services/pricing.js, kept
      // inline here on purpose — this line charges live cards. The test file
      // tests/billing-health.test.mjs asserts the two agree.
      const amount = interval === 'yearly' ? 99000 : 9900;
      const orderId = 'renew_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);

      try {
        const chargeRes = await fetch(TOSS_API + '/billing/' + p.toss_billing_key, {
          method: 'POST',
          headers: { 'Authorization': tossAuth(), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerKey: p.toss_customer_key,
            amount,
            orderId,
            orderName: interval === 'yearly' ? '5DO Pro 연간 갱신' : '5DO Pro 월간 갱신',
          }),
        });
        const chargeData = await chargeRes.json();

        if (chargeRes.ok) {
          const newEnd = new Date();
          if (interval === 'yearly') newEnd.setFullYear(newEnd.getFullYear() + 1);
          else newEnd.setMonth(newEnd.getMonth() + 1);

          await sbAdmin.from('profiles').update({
            subscription_id: chargeData.paymentKey,
            current_period_end: newEnd.toISOString(),
          }).eq('id', p.id);

          await sbAdmin.from('subscription_events').insert({
            user_id: p.id, event_type: 'toss_renewal_success', provider: 'toss',
            payload: { orderId, amount, paymentKey: chargeData.paymentKey },
          });
          renewed++;
        } else {
          // Payment failed — downgrade to free
          await sbAdmin.from('profiles').update({
            tier: 'free', subscription_status: 'past_due',
          }).eq('id', p.id);

          await sbAdmin.from('subscription_events').insert({
            user_id: p.id, event_type: 'toss_renewal_failed', provider: 'toss',
            payload: { orderId, error: chargeData.message },
          });
          failed++;
        }
      } catch (e) {
        console.error(`[Toss Renew] Failed for ${p.id}:`, e.message);
        failed++;
      }
    }

    console.log(`[Toss Renew] ${renewed} renewed, ${failed} failed out of ${dueProfiles.length}`);
    res.json({ ok: true, renewed, failed, total: dueProfiles.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Billing health ───
//
// A Toss subscription is only charged when something POSTs /api/toss/renew.
// Nothing in this repo schedules that, and when the external cron is missing
// the failure is completely silent: the row stays subscription_status='active',
// isProEffective() honors 'active' without consulting current_period_end, so
// the subscriber keeps full Pro access, is never billed, and never complains.
// That is how six monthly subscribers went 42-132 days uncharged before anyone
// counted. This reports the condition; it grants and revokes nothing.
async function auditBillingHealth() {
  if (!sbAdmin) return { configured: false, activePro: 0, stalled: [] };
  const { data, error } = await sbAdmin.from('profiles')
    .select('id, email, tier, subscription_status, tier_source, current_period_end, toss_interval')
    .eq('tier', 'pro')
    .eq('subscription_status', 'active');
  if (error) return { configured: true, error: error.message, activePro: 0, stalled: [] };
  const now = new Date();
  const rows = data || [];
  const stalled = rows
    .map(p => {
      const overdueDays = billingStalledDays(p.tier, p.subscription_status, p.current_period_end, now);
      const interval = p.toss_interval === 'yearly' ? 'yearly' : 'monthly';
      const cycleDays = interval === 'yearly' ? 365 : 30;
      const missedCycles = overdueDays ? Math.floor(overdueDays / cycleDays) : 0;
      return { ...p, overdueDays, interval, missedCycles,
               uncollected: missedCycles * renewalAmount(interval) };
    })
    .filter(p => p.overdueDays > 0)
    .sort((a, b) => b.overdueDays - a.overdueDays);
  return { configured: true, activePro: rows.length, stalled };
}

// On-demand check. Same admin key as the other operational endpoints.
app.get('/api/admin/billing-health', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!adminKey || adminKey !== process.env.ADMIN_GRANT_KEY) return res.status(403).json({ error: 'Unauthorized' });
  const r = await auditBillingHealth();
  if (!r.configured) return res.status(501).json({ error: 'Not configured' });
  if (r.error) return res.status(500).json({ error: r.error });
  res.json({
    ok: r.stalled.length === 0,
    graceDays: BILLING_GRACE_DAYS,
    activePro: r.activePro,
    stalledCount: r.stalled.length,
    uncollectedKRW: r.stalled.reduce((s, p) => s + p.uncollected, 0),
    stalled: r.stalled.map(p => ({
      id: p.id, email: p.email, source: p.tier_source, interval: p.interval,
      currentPeriodEnd: p.current_period_end,
      overdueDays: p.overdueDays, missedCycles: p.missedCycles, uncollectedKRW: p.uncollected,
    })),
  });
});

// Feature flags
app.get('/api/flags', async (_req, res) => {
  if (!sbAdmin) return res.json({ subscription_live: false });
  try {
    const { data } = await sbAdmin.from('feature_flags').select('key, enabled');
    const flags = {};
    (data || []).forEach(f => { flags[f.key] = f.enabled; });
    res.json(flags);
  } catch (e) {
    res.json({ subscription_live: false });
  }
});

// ─── Static Routes (Tests & Public) ───
app.use('/tests', express.static(path.join(__dirname, 'tests')));
app.use('/public', express.static(path.join(__dirname, 'public')));

// ✅ 0) /assets 를 루트 assets 폴더로 정적 서빙 (banners + nav + nav html/images)
app.use('/assets', express.static(path.join(__dirname, 'assets'), { extensions: ['html'] }));

// ✅ 1) /landing 정적 서빙
app.use('/landing', express.static(path.join(__dirname, 'public', 'landing'), { extensions: ['html'] }));

// The natal module and its ephemeris are served from their one home under
// akashic-frequency/. Mounted here rather than copied: two copies of the engine
// would drift, and the whole point of the standalone app is that it is the same
// code. The two mounts have to be siblings, because index.js resolves the
// ephemeris as `../vendor/cnh.js` relative to its own URL.
app.use('/lib/natal', express.static(path.join(__dirname, 'akashic-frequency', 'public', 'natal')));
app.use('/lib/vendor', express.static(path.join(__dirname, 'akashic-frequency', 'public', 'vendor')));

// ✅ 2) 호스트별 홈(/) 분기: 5do.app = 앱, 5do.co.kr = 랜딩
app.get('/', (req, res) => {
  const host = (req.headers.host || '').split(':')[0].toLowerCase();
  if (host === '5do.app' || host === 'www.5do.app') {
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  if (isNatalHost(req)) return res.sendFile(NATAL_APP_HTML);
  return res.sendFile(path.join(__dirname, 'public', 'landing', 'index.html'));
});

// Short, country-neutral aliases for the English landing — used as the shareable
// URL for North-American viral traffic (e.g. 5do.app/en). Serves the page in
// place (no redirect) so the pretty URL stays in the address bar.
// Host-guarded: these used to answer on every host, so the natal domain would
// have served the 5DO landing at /en.
app.get(['/en', '/us'], (req, res, next) => {
  if (isNatalHost(req)) return next();
  res.sendFile(path.join(__dirname, 'public', 'landing', 'en', 'index.html'));
});

// ── robots.txt / sitemap.xml ──────────────────────────────────────────────
// Neither existed before 2026-11-02. Both MUST branch on host: this one server
// answers for 5do.app, 5do.co.kr and the natal domains, and a sitemap may only
// list URLs on the host that served it — a single static file with absolute
// URLs would be invalid on two of the three. Same reason robots.txt names a
// different Sitemap: line per host.
function siteHost(req) {
  const host = (req.headers.host || '').split(':')[0].toLowerCase();
  if (host === '5do.app' || host === 'www.5do.app') return 'app';
  if (isNatalHost(req)) return 'natal';
  return 'landing';
}

app.get('/robots.txt', (req, res) => {
  const kind = siteHost(req);
  const origin = kind === 'app' ? 'https://5do.app'
    : kind === 'natal' ? `https://${NATAL_CANONICAL || (req.headers.host || '').split(':')[0]}`
    : 'https://5do.co.kr';
  res.type('text/plain').send([
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin.html',   // admin console — x-admin-key gated, but keep it out of the index
    'Disallow: /api/',
    'Disallow: /tests/',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n'));
});

app.get('/sitemap.xml', (req, res) => {
  const kind = siteHost(req);
  let origin, paths;
  if (kind === 'app') {
    origin = 'https://5do.app';
    // '/' is the meta-refresh shim; '/5do.html' is the app it points at.
    paths = ['/', '/5do.html', '/en'];
  } else if (kind === 'natal') {
    origin = `https://${NATAL_CANONICAL || (req.headers.host || '').split(':')[0]}`;
    paths = ['/'];
  } else {
    origin = 'https://5do.co.kr';
    paths = ['/', '/landing/en/', '/landing/generator-manual.html',
             '/landing/en/generator-manual.html', '/landing/terms.html',
             '/landing/privacy.html', '/landing/en/terms.html', '/landing/en/privacy.html'];
  }
  // hreflang pairs in the sitemap too: the ko and en landings are separate
  // documents for the same product and were competing with each other.
  const alt = kind === 'landing'
    ? '\n    <xhtml:link rel="alternate" hreflang="ko" href="https://5do.co.kr/"/>' +
      '\n    <xhtml:link rel="alternate" hreflang="en" href="https://5do.co.kr/landing/en/"/>'
    : '';
  const urls = paths.map(p =>
    `  <url>\n    <loc>${origin}${p}</loc>${alt}\n  </url>`).join('\n');
  res.type('application/xml').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"' +
    ' xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' + urls + '\n</urlset>\n');
});

// 기존 public 정적 서빙(앱 파일들)
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.get('/healthz', (_req, res) => res.status(200).send('ok'));

// SPA fallback
app.get('*', (req, res, next) => {
  // 정적 리소스면 next()
  if (req.path.match(/\.(js|css|png|jpg|jpeg|gif|webp|avif|svg|ico|mp3|wav|ogg|m4a|mp4|webm|json|txt|xml|woff|woff2|ttf|otf)$/i))
    return next();

  const host = (req.headers.host || '').split(':')[0].toLowerCase();

  // 5do.app 은 앱으로 fallback
  if (host === '5do.app' || host === 'www.5do.app') {
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }

  if (isNatalHost(req)) return res.sendFile(NATAL_APP_HTML);

  // Everything else falls back to the 5DO landing. Note this is a default, not
  // a 404: point a new domain here without adding it to NATAL_HOSTS and it will
  // quietly serve the 5DO landing page instead of erroring, which is a hard
  // thing to notice. tests/natal-app-routing.test.mjs pins the branches.
  return res.sendFile(path.join(__dirname, 'public', 'landing', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`5DIO server http://localhost:${PORT}`);
  console.log('[Config] TOSS_SECRET_KEY:', !!process.env.TOSS_SECRET_KEY);
  console.log('[Config] SUPABASE_SERVICE_ROLE_KEY:', !!process.env.SUPABASE_SERVICE_ROLE_KEY);
  console.log('[Config] sbAdmin:', !!sbAdmin);
  console.log('[Config] ADMIN_GRANT_KEY:', !!process.env.ADMIN_GRANT_KEY,
              process.env.ADMIN_GRANT_KEY ? '' : '— /api/toss/renew will answer 403, so renewals cannot run');

  // Runs on every boot, which on Render means every deploy and every restart.
  // Deliberately not behind a request: the whole point is that nobody was
  // looking. No email addresses here — logs are the wrong place for them; the
  // admin endpoint returns those.
  auditBillingHealth().then(r => {
    if (!r.configured) return;
    if (r.error) { console.warn('[Billing] health check failed:', r.error); return; }
    if (!r.stalled.length) {
      console.log(`[Billing] OK — ${r.activePro} active Pro, none past current_period_end`);
      return;
    }
    const won = r.stalled.reduce((s, p) => s + p.uncollected, 0);
    console.warn(`[Billing] !! ${r.stalled.length} of ${r.activePro} active Pro subscriptions are past current_period_end (grace ${BILLING_GRACE_DAYS}d).`);
    console.warn(`[Billing]    They still have full access and have not been charged. Uncollected so far: KRW ${won.toLocaleString('en-US')}.`);
    console.warn('[Billing]    Only POST /api/toss/renew charges them, and nothing in this repo schedules it — check the external cron.');
    for (const p of r.stalled) {
      console.warn(`[Billing]    ${p.id} — ${p.overdueDays}d overdue, ${p.missedCycles} missed ${p.interval} cycle(s) [${p.tier_source || '?'}]`);
    }
    console.warn('[Billing]    Details with contact addresses: GET /api/admin/billing-health');
  }).catch(e => console.warn('[Billing] health check error:', e.message));
});

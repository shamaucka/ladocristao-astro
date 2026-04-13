import type { APIRoute } from "astro"
import { corsHeaders } from "@/lib/cors"
import { capiEvent } from "@/services/tracking-meta"
import { db } from "@/db/index.js"
import { sql } from "drizzle-orm"

// Ensure checkout_event table exists (idempotent)
let _tableReady = false
async function ensureCheckoutTable() {
  if (_tableReady) return
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS checkout_event (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        order_id TEXT,
        step TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `)
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ce_session ON checkout_event(session_id)`)
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ce_step ON checkout_event(step)`)
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_ce_created ON checkout_event(created_at)`)
    _tableReady = true
  } catch (e: any) { console.error("[Track] table init:", e.message) }
}

/**
 * POST /api/store/track
 * Recebe eventos do frontend e envia via CAPI (server-side)
 * para deduplicação com o Pixel (browser-side).
 *
 * Body: { event, eventId, value, currency, contentIds, contentName,
 *         numItems, sourceUrl, fbp, fbc, email, phone, externalId }
 *
 * Checkout funnel: { event: "checkout_step", step, sessionId, orderId? }
 */
export const POST: APIRoute = async ({ request }) => {
  const headers = { "Content-Type": "application/json", ...corsHeaders }
  try {
    const body = await request.json()
    const { event } = body

    if (!event) {
      return new Response(JSON.stringify({ error: "event required" }), { status: 400, headers })
    }

    // ── Checkout funnel step tracking ──
    if (event === "checkout_step") {
      const { step, sessionId, orderId } = body
      const validSteps = ["cart", "identification", "address", "payment", "order_created", "purchase"]
      if (!step || !validSteps.includes(step) || !sessionId) {
        return new Response(JSON.stringify({ error: "step and sessionId required" }), { status: 400, headers })
      }
      await ensureCheckoutTable()
      const id = `ce-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      db.execute(sql`
        INSERT INTO checkout_event (id, session_id, order_id, step)
        VALUES (${id}, ${sessionId}, ${orderId || null}, ${step})
      `).catch(e => console.error("[Track] checkout_step:", e.message))
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers })
    }

    // ── CAPI events ──
    const { eventId, value, currency, contentIds, contentName, numItems, sourceUrl, fbp, fbc, email, phone, externalId } = body
    const allowed = ["AddToCart", "ViewContent", "InitiateCheckout", "AddPaymentInfo"]
    if (!allowed.includes(event)) {
      return new Response(JSON.stringify({ error: "event not allowed" }), { status: 400, headers })
    }

    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
      || request.headers.get("cf-connecting-ip")
      || undefined
    const userAgent = request.headers.get("user-agent") || undefined

    capiEvent({
      event_name: event,
      eventId,
      value,
      currency,
      contentIds,
      contentName,
      numItems,
      sourceUrl,
      ip,
      userAgent,
      fbp,
      fbc,
      email,
      phone,
      externalId,
    }).catch(err => console.error(`[CAPI ${event}]`, err.message))

    return new Response(JSON.stringify({ ok: true }), { status: 200, headers })
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers })
  }
}

export const OPTIONS: APIRoute = async () => {
  return new Response(null, { status: 204, headers: corsHeaders })
}

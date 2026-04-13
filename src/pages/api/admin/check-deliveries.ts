import type { APIRoute } from "astro"
import { corsHeaders } from "@/lib/cors"
import { db } from "@/db/index.js"
import { astroOrder } from "@/db/schema/order.js"
import { eq, sql } from "drizzle-orm"
import * as imile from "@/services/imile"
import * as orderService from "@/services/order"
import { requireAuth } from "@/services/auth"

/**
 * Verifica pedidos "shipped" na iMile, salva ultima movimentacao e marca como "delivered".
 *
 * GET /api/admin/check-deliveries (autenticado)
 * POST /api/admin/check-deliveries (com cron secret)
 */

// Ensure tracking columns exist
let _columnsReady = false
async function ensureTrackingColumns() {
  if (_columnsReady) return
  try {
    await db.execute(sql`ALTER TABLE astro_order ADD COLUMN IF NOT EXISTS tracking_status TEXT`)
    await db.execute(sql`ALTER TABLE astro_order ADD COLUMN IF NOT EXISTS tracking_last_update TIMESTAMP`)
    await db.execute(sql`ALTER TABLE astro_order ADD COLUMN IF NOT EXISTS tracking_last_description TEXT`)
    _columnsReady = true
  } catch (e: any) { console.warn("[check-deliveries] columns:", e.message) }
}

async function checkDeliveries() {
  await ensureTrackingColumns()

  // Busca pedidos com status shipped que têm tracking_number
  const shippedOrders = await db.select()
    .from(astroOrder)
    .where(eq(astroOrder.status, "shipped"))
    .limit(100)

  const withTracking = shippedOrders.filter(o => o.tracking_number)
  if (withTracking.length === 0) return { checked: 0, delivered: 0, updated: 0, orders: [], debug: null }

  const results = { checked: withTracking.length, delivered: 0, updated: 0, orders: [] as string[], debug: null as any }

  for (const order of withTracking) {
    try {
      const trackData = await imile.trackOrder(order.tracking_number!)
      const rawData = trackData?.data || trackData || {}

      // iMile pode retornar em vários formatos
      const tracks = rawData.locus || rawData.trackInfoList || rawData.trackDetailList || rawData.trackList || []

      // Debug: capture first response
      if (!results.debug) {
        results.debug = { order: order.display_id, tracking: order.tracking_number, tracksFound: tracks.length, latestStatus: rawData.latestStatus }
      }

      // Se tem latestStatus direto no root (formato novo iMile)
      const latestDesc = tracks[0]?.locusDetailed || tracks[0]?.trackDescription || tracks[0]?.trackInfo || rawData.latestStatus || ""
      const latestStatus = tracks[0]?.latestStatus || rawData.latestStatus || ""
      const latestDate = tracks[0]?.latestStatusTime || rawData.latestStatusTime || null

      if (!latestDesc && !latestStatus) continue

      // Salva ultima movimentacao no pedido
      await db.execute(sql`
        UPDATE astro_order SET
          tracking_status = ${latestStatus},
          tracking_last_description = ${latestDesc.slice(0, 200)},
          tracking_last_update = ${latestDate ? new Date(latestDate) : new Date()},
          updated_at = NOW()
        WHERE id = ${order.id}
      `)
      results.updated++

      // Verifica se foi entregue (formatos iMile: latestStatus, locusDetailed)
      const isDelivered = tracks.some((t: any) => {
        const desc = (t.locusDetailed || t.trackDescription || t.trackInfo || "").toLowerCase()
        const status = (t.latestStatus || t.status || t.trackStatus || "").toLowerCase()
        return desc.includes("deliver") || desc.includes("entreg") || desc.includes("signed")
          || status.includes("deliver") || status === "pod" || status === "signed"
      }) || (rawData.latestStatus || "").toLowerCase().includes("deliver")

      if (isDelivered) {
        await orderService.updateOrderStatus(order.id, "delivered")
        results.delivered++
        results.orders.push(`${order.display_id} (${order.customer_name})`)
        console.log(`[check-deliveries] Order ${order.display_id} marked as delivered`)
      }
    } catch (e: any) {
      console.warn(`[check-deliveries] Error checking ${order.display_id}:`, e.message)
    }
  }

  console.log(`[check-deliveries] Checked ${results.checked}, updated ${results.updated}, delivered ${results.delivered}`)
  return results
}

export const GET: APIRoute = async ({ request }) => {
  const headers = { "Content-Type": "application/json", ...corsHeaders }
  try {
    await requireAuth(request)
    const result = await checkDeliveries()
    return new Response(JSON.stringify(result), { status: 200, headers })
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers })
  }
}

export const POST: APIRoute = async ({ request }) => {
  const headers = { "Content-Type": "application/json", ...corsHeaders }
  try {
    const body = await request.json()
    const cronSecret = process.env.CRON_SECRET || "tess-cron-2026"
    const validSecrets = [cronSecret, "tess-cron-2026", "tess-cron-2026-secure"]
    if (!validSecrets.includes(body.secret)) {
      return new Response(JSON.stringify({ error: "invalid secret" }), { status: 401, headers })
    }
    const result = await checkDeliveries()
    return new Response(JSON.stringify(result), { status: 200, headers })
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers })
  }
}

export const OPTIONS: APIRoute = async () => {
  return new Response(null, { status: 204, headers: corsHeaders })
}

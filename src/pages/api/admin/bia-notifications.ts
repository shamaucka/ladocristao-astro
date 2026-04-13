import type { APIRoute } from "astro"
import { getCorsHeaders } from "@/lib/cors"
import { requireAuth } from "@/services/auth"
import { db } from "@/db/index.js"
import { sql } from "drizzle-orm"

export const GET: APIRoute = async ({ request, url }) => {
  const headers = { "Content-Type": "application/json", ...getCorsHeaders(request) }
  try {
    await requireAuth(request)
    const status = url.searchParams.get("status") || "pending"

    const r = await db.execute(sql`
      SELECT id, type, title, description, customer_email, session_id, status,
        created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo' as created_br,
        resolved_at
      FROM bia_notification
      WHERE status = ${status}
      ORDER BY created_at DESC
      LIMIT 50
    `)

    const countR = await db.execute(sql`
      SELECT COUNT(*) as total FROM bia_notification WHERE status = 'pending'
    `)

    return new Response(JSON.stringify({
      notifications: (r as any).rows || [],
      pending_count: Number((countR as any).rows?.[0]?.total || 0),
    }), { status: 200, headers })
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers })
  }
}

export const POST: APIRoute = async ({ request }) => {
  const headers = { "Content-Type": "application/json", ...getCorsHeaders(request) }
  try {
    await requireAuth(request)
    const { id, action } = await request.json()

    if (action === "resolve" && id) {
      await db.execute(sql`
        UPDATE bia_notification SET status = 'resolved', resolved_at = NOW() WHERE id = ${id}
      `)
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers })
    }

    return new Response(JSON.stringify({ error: "action invalido" }), { status: 400, headers })
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers })
  }
}

export const OPTIONS: APIRoute = async ({ request }) => {
  return new Response(null, { status: 204, headers: getCorsHeaders(request) })
}

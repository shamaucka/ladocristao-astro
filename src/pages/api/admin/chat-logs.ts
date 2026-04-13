import type { APIRoute } from "astro"
import { getCorsHeaders } from "@/lib/cors"
import { requireAuth } from "@/services/auth"
import { db } from "@/db/index.js"
import { sql } from "drizzle-orm"

export const GET: APIRoute = async ({ request, url }) => {
  const headers = { "Content-Type": "application/json", ...getCorsHeaders(request) }
  try {
    await requireAuth(request)
    const days = parseInt(url.searchParams.get("days") || "1")
    const limit = Math.min(parseInt(url.searchParams.get("limit") || "100"), 500)

    const r = await db.execute(sql`
      SELECT id, session_id, user_message, bot_reply,
        created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo' as created_br
      FROM chat_log
      WHERE created_at >= NOW() - ${days + ' days'}::interval
      ORDER BY created_at DESC
      LIMIT ${limit}
    `)
    const logs = (r as any).rows || []

    // Stats
    const stats = await db.execute(sql`
      SELECT
        COUNT(*) as total_messages,
        COUNT(DISTINCT session_id) as unique_sessions,
        MIN(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo') as first_msg,
        MAX(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo') as last_msg
      FROM chat_log
      WHERE created_at >= NOW() - ${days + ' days'}::interval
    `)

    return new Response(JSON.stringify({
      stats: (stats as any).rows?.[0] || {},
      logs,
    }), { status: 200, headers })
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers })
  }
}

export const OPTIONS: APIRoute = async ({ request }) => {
  return new Response(null, { status: 204, headers: getCorsHeaders(request) })
}

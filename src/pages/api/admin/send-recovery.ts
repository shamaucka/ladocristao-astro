import type { APIRoute } from "astro"
import { getCorsHeaders } from "@/lib/cors"
import { requireAuth } from "@/services/auth"
import { sendRecoveryEmail } from "@/services/email"

export const POST: APIRoute = async ({ request }) => {
  const headers = { "Content-Type": "application/json", ...getCorsHeaders(request) }
  try {
    await requireAuth(request)
    const { customers } = await request.json()

    if (!Array.isArray(customers) || customers.length === 0) {
      return new Response(JSON.stringify({ error: "customers array required" }), { status: 400, headers })
    }

    const results: Array<{ email: string; ok: boolean; error?: string }> = []
    for (const c of customers) {
      try {
        await sendRecoveryEmail({ customer_email: c.email, customer_name: c.name })
        results.push({ email: c.email, ok: true })
      } catch (e: any) {
        results.push({ email: c.email, ok: false, error: e.message })
      }
      // Rate limit 500ms
      await new Promise(r => setTimeout(r, 500))
    }

    const sent = results.filter(r => r.ok).length
    const failed = results.filter(r => !r.ok).length
    return new Response(JSON.stringify({ sent, failed, results }), { status: 200, headers })
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers })
  }
}

export const OPTIONS: APIRoute = async ({ request }) => {
  return new Response(null, { status: 204, headers: getCorsHeaders(request) })
}

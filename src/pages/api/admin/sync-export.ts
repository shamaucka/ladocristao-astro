import type { APIRoute } from "astro";
import { desc, sql } from "drizzle-orm";
import { db } from "@/db/index.js";
import { astroOrder } from "@/db/schema/order.js";
import { corsHeaders } from "@/lib/cors";

// Dedicated sync endpoint for LadoHelp
// Auth: ?secret=SYNC_SECRET (shared secret, not JWT)
// Pagination: ?offset=0&limit=100

export const GET: APIRoute = async ({ url }) => {
  try {
    const secret = url.searchParams.get("secret");
    const expectedSecret = import.meta.env.SYNC_SECRET || process.env.SYNC_SECRET;

    if (!expectedSecret || secret !== expectedSecret) {
      return new Response(
        JSON.stringify({ error: "Unauthorized" }),
        { status: 401, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    const offset = parseInt(url.searchParams.get("offset") || "0");
    const limit = Math.min(parseInt(url.searchParams.get("limit") || "100"), 500);

    const orders = await db
      .select({
        id: astroOrder.id,
        display_id: astroOrder.display_id,
        status: astroOrder.status,
        payment_status: astroOrder.payment_status,
        customer_name: astroOrder.customer_name,
        customer_email: astroOrder.customer_email,
        customer_cpf: astroOrder.customer_cpf,
        customer_phone: astroOrder.customer_phone,
        items: astroOrder.items,
        total: astroOrder.total,
        shipping_cost: astroOrder.shipping_cost,
        tracking_number: astroOrder.tracking_number,
        tracking_url: astroOrder.tracking_url,
        shipping_address_line1: astroOrder.shipping_address_line1,
        shipping_address_line2: astroOrder.shipping_address_line2,
        shipping_neighborhood: astroOrder.shipping_neighborhood,
        shipping_city: astroOrder.shipping_city,
        shipping_state: astroOrder.shipping_state,
        shipping_postal_code: astroOrder.shipping_postal_code,
        created_at: astroOrder.created_at,
        updated_at: astroOrder.updated_at,
      })
      .from(astroOrder)
      .orderBy(desc(astroOrder.created_at))
      .offset(offset)
      .limit(limit);

    const totalResult = await db
      .select({ count: sql<number>`COUNT(*)` })
      .from(astroOrder);
    const total = Number(totalResult[0]?.count || 0);

    return new Response(
      JSON.stringify({
        orders,
        pagination: { offset, limit, total, hasMore: offset + limit < total },
      }),
      { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );
  } catch (err: any) {
    console.error("[sync-export] Error:", err);
    return new Response(
      JSON.stringify({ error: err.message || "Erro interno" }),
      { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );
  }
};

export const OPTIONS: APIRoute = async () => {
  return new Response(null, { status: 204, headers: corsHeaders });
};

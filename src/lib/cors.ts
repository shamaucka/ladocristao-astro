const ALLOWED_ORIGINS = (
  process.env.ALLOWED_ORIGINS ||
  "https://ladocristao.com.br,https://www.ladocristao.com.br,https://painel.ladocristao.com.br,http://localhost:3005,http://localhost:3006,http://localhost:4000"
)
  .split(",")
  .map((o) => o.trim())

export function getCorsHeaders(request?: Request): Record<string, string> {
  const requestOrigin = request?.headers.get("Origin") ?? ""
  const origin = ALLOWED_ORIGINS.includes(requestOrigin) ? requestOrigin : ALLOWED_ORIGINS[0]

  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  }
}

// corsHeaders: wildcard e seguro porque:
// - Admin endpoints exigem Bearer token (nao cookie)
// - Access-Control-Allow-Credentials NAO e setado (browser nao envia cookies cross-origin)
// - Store endpoints sao publicos por design
// Auth endpoint usa getCorsHeaders(request) para origin check estrito
export const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
}

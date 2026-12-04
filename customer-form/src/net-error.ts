/**
 * Сетевая ошибка fetch (Node/undici: «fetch failed», причина — в cause) → понятный текст.
 * Главный случай: сервер ходит в корпоративные системы через VPN, а контейнер видит
 * публичный адрес того же имени (устаревший DNS) — TLS отвечает «не тот сертификат».
 * Сторож harness/deploy/corp-dns-watch.sh перезапускает такой контейнер сам.
 */
export function explainNetError(e: unknown, service: string): string {
  const err = e as { message?: string; name?: string; cause?: { code?: string; message?: string } }
  const code = err?.cause?.code ?? ''
  const raw = `${err?.message ?? e}${err?.cause?.message ? `: ${err.cause.message}` : ''}`.slice(0, 160)
  if (/CERT_ALTNAME|ERR_TLS_CERT|UNABLE_TO_VERIFY|SELF_SIGNED|CERT_HAS_EXPIRED/.test(code)) {
    return `${service} недоступен из сети портала: по имени отвечает не тот узел (сертификат ${code}) — похоже, DNS корпоративной сети (VPN) у портала устарел`
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return `${service} недоступен из сети портала: имя не находится в DNS (${code}) — проверьте VPN сервера`
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test(code)) return `${service} недоступен из сети портала: соединение отклонено (${code}) — проверьте VPN сервера`
  if (/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/.test(code) || err?.name === 'TimeoutError') return `${service} не ответил вовремя (${code || 'таймаут'})`
  return `${service} не ответил (${raw})`
}

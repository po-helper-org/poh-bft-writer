/** Один снимок на открытую страницу портала; параллельные читатели ждут один запрос. */
export function requirementsCache<T>(fetchSnapshot: () => Promise<T>, now = Date.now) {
  const lifetime = 5 * 60_000
  let saved: { promise: Promise<T>; expires: number } | undefined
  return {
    clear() { saved = undefined },
    read() {
      if (saved && now() < saved.expires) return saved.promise
      const entry = { promise: fetchSnapshot(), expires: Infinity }
      saved = entry
      entry.promise.then(() => { entry.expires = now() + lifetime }, () => { if (saved === entry) saved = undefined })
      return entry.promise
    },
  }
}

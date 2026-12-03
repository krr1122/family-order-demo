function simulatedDb() {
  let table = new Map()
  let queue = Promise.resolve()
  function makeHandle(store) {
    return { collection(name) {
      function createQuery(filters, sorts, skip, limit) {
        return {
          where(next) { return createQuery(next, sorts, skip, limit) },
          orderBy(field, direction) { return createQuery(filters, [...sorts, [field, direction]], skip, limit) },
          skip(n) { return createQuery(filters, sorts, n, limit) },
          limit(n) { return createQuery(filters, sorts, skip, n) },
          async get() {
            const rows = [...store().entries()].filter(([key, row]) =>
              key.startsWith(name + '/') &&
              Object.entries(filters).every(([k, v]) =>
                v && typeof v === 'object' ? v.gte <= row[k] && row[k] <= v.lte : row[k] === v)
            ).map(([, v]) => structuredClone(v))
            rows.sort((a, b) => {
              for (const [field, direction] of sorts) {
                if (a[field] !== b[field]) return (a[field] > b[field] ? 1 : -1) * (direction === 'desc' ? -1 : 1)
              }
              return 0
            })
            return { data: rows.slice(skip, skip + limit) }
          }
        }
      }
      return {
        ...createQuery({}, [], 0, 20),
        doc(id) {
          const key = name + '/' + id
          return {
            async get() { return { data: structuredClone(store().get(key) || null) } },
            async set({ data }) { store().set(key, structuredClone({ _id: id, ...data })) },
            async update({ data }) {
              if (!store().has(key)) throw Error('不存在')
              store().set(key, structuredClone({ ...store().get(key), ...data }))
            },
            async remove() { store().delete(key) }
          }
        }
      }
    } }
  }
  return {
    ...makeHandle(() => table),
    command: { gte: (gte) => ({ and: ({ lte }) => ({ gte, lte }) }), lte: (lte) => ({ lte }) },
    async runTransaction(fn) {
      const run = queue.then(async () => {
        const copy = structuredClone(table)
        const result = await fn(makeHandle(() => copy))
        table = copy
        return { result }
      })
      queue = run.catch(() => {})
      return run
    },
    dump: () => table
  }
}

module.exports = { simulatedDb }

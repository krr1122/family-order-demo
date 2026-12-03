'use strict'

const { chinaDate } = require('./assistant')

const ONE_DAY = 86_400_000
const DAYS_IN_RANKING = 28
const PAGE_SIZE = 100
const RESULT_LIMIT = 10
const MEALS = ['breakfast', 'dinner', 'snack', 'supper']
const MEMBER_NAMES = { cook: '成员一', order: '成员二' }
const ROLES = Object.keys(MEMBER_NAMES)

const toMeal = (type) => type === 'lunch' ? 'breakfast' : type
const rowsOf = (value) => Array.isArray(value) ? value : []
const cleanName = (value) => typeof value === 'string' ? value.trim() : ''
const displayName = (member, role) => cleanName(member && member.displayName) || MEMBER_NAMES[role]

function orderDishes(order) {
  const dishes = new Map()
  for (const dish of rowsOf(order.dishes)) {
    if (!dish || typeof dish.dishId !== 'string' || !dish.dishId) continue
    const name = cleanName(dish.name)
    if (name && !dishes.has(dish.dishId)) dishes.set(dish.dishId, name)
  }
  return dishes
}

function topTen(rows) {
  return rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN') ||
    a.id.localeCompare(b.id)).slice(0, RESULT_LIMIT)
}

function mostOrdered(orders) {
  const tally = new Map()
  for (const order of orders) {
    const mealType = toMeal(order.mealType)
    if (order.confirmed !== true || !MEALS.includes(mealType)) continue
    const slot = order.date + '|' + mealType
    for (const [id, name] of orderDishes(order)) {
      const entry = tally.get(id) || { id, slots: new Set() }
      entry.name = name
      entry.slots.add(slot)
      tally.set(id, entry)
    }
  }
  return topTen([...tally.values()].map(({ id, name, slots }) => ({ id, name, count: slots.size })))
}

function mostLiked(favorites, reviews) {
  const latest = new Map(ROLES.map((role) => [role, new Map()]))
  function record(row, positive) {
    const memberSignals = latest.get(row.actorMemberId)
    const name = cleanName(row.dishName)
    if (!memberSignals || typeof row.dishId !== 'string' || !row.dishId || !name) return
    const prior = memberSignals.get(row.dishId)
    if (!prior || prior.createdAt < row.createdAt) {
      memberSignals.set(row.dishId, { name, positive, createdAt: row.createdAt })
    }
  }
  for (const favorite of favorites) record(favorite, true)
  for (const review of reviews) {
    if (review.type === 'review' && [1, 2, 4, 5].includes(review.rating)) {
      record(review, review.rating >= 4)
    }
  }

  const tally = new Map()
  for (const memberSignals of latest.values()) {
    for (const [id, signal] of memberSignals) {
      if (!signal.positive) continue
      const prior = tally.get(id)
      const { name, createdAt } = !prior || prior.createdAt < signal.createdAt ? signal : prior
      tally.set(id, { id, name, createdAt, count: (prior ? prior.count : 0) + 1 })
    }
  }
  return topTen([...tally.values()].map(({ id, name, count }) => ({ id, name, count })))
}

function createKitchenOverview({ db, now = Date.now, collections, memberOf, fetchDoc, recordKey, invalid, readDailyCook }) {
  async function scan(collection, filter, sort, direction) {
    const query = db.collection(collection).where(filter).orderBy(sort, direction).orderBy('_id', 'asc')
    const rows = []
    for (let skip = 0; ; skip += PAGE_SIZE) {
      const page = rowsOf((await query.skip(skip).limit(PAGE_SIZE).get()).data)
      rows.push(...page)
      if (page.length < PAGE_SIZE) return rows
    }
  }

  async function ranking(pairId, startDate, endDate) {
    const range = (start, end) => db.command.gte(start).and(db.command.lte(end))
    const start = new Date(startDate + 'T00:00:00+08:00').toISOString()
    const end = new Date(Date.parse(endDate + 'T00:00:00+08:00') + ONE_DAY - 1).toISOString()
    const feedback = { pairId, createdAt: range(start, end) }
    const [orders, favorites, reviews] = await Promise.all([
      scan(collections.orders, { pairId, date: range(startDate, endDate) }, 'date', 'asc'),
      scan(collections.favorites || 'bubu_favorites', feedback, 'createdAt', 'desc'),
      scan(collections.moments || 'bubu_moments', feedback, 'createdAt', 'desc')
    ])
    return { startDate, endDate, mostOrdered: mostOrdered(orders), mostLiked: mostLiked(favorites, reviews) }
  }

  async function shoppingSummary(pairId, date, confirmed, record) {
    const shopping = record && record.pairId === pairId && record.date === date ? record : null
    const available = new Set(rowsOf(shopping && shopping.items).concat(rowsOf(shopping && shopping.atHome)).map(cleanName))
    const needed = new Set(rowsOf(shopping && shopping.extras).map(cleanName).filter(Boolean))
    const unknown = new Set()
    const entries = [...confirmed]
    // 单餐可以包含多道菜，分批读取以限制并发请求数。
    for (let i = 0; i < entries.length; i += 20) {
      const batch = entries.slice(i, i + 20)
      const dishes = await Promise.all(batch.map(([id]) =>
        fetchDoc(db, collections.dishes, recordKey(pairId, 'dishes', id))))
      dishes.forEach((dish, index) => {
        const names = rowsOf(dish && dish.pairId === pairId && dish.ingredients)
          .map((ingredient) => cleanName(typeof ingredient === 'string' ? ingredient : ingredient && ingredient.name))
          .filter(Boolean)
        if (!names.length) unknown.add(batch[index][1])
        names.forEach((name) => needed.add(name))
      })
    }
    return {
      missingIngredients: [...needed].filter((name) => !available.has(name)),
      unknownDishes: [...unknown]
    }
  }

  async function today(member, openId, date) {
    const { pairId, role, peerId } = member
    const partnerRole = role === 'cook' ? 'order' : 'cook'
    const [orders, cook, record, peer] = await Promise.all([
      scan(collections.orders, { pairId, date }, 'date', 'asc'),
      readDailyCook({ op: 'get', date }, openId),
      fetchDoc(db, collections.shopping, recordKey(pairId, 'shopping', date)),
      peerId ? fetchDoc(db, collections.accounts, peerId) : null
    ])
    const partner = peer && peer.pairId === pairId && peer.role === partnerRole ? peer : null
    const mealData = new Map(MEALS.map((mealType) => [mealType, { confirmed: new Map(), drafts: [] }]))
    for (const order of orders) {
      const meal = mealData.get(toMeal(order.mealType))
      if (!meal) continue
      const dishes = orderDishes(order)
      if (!dishes.size) continue
      if (order.confirmed === true) {
        for (const [id, name] of dishes) meal.confirmed.set(id, name)
      } else if (order.confirmed === false) {
        const mine = order.creatorOpenId === openId
        const ownerName = mine ? displayName(member, role) : displayName(partner, partnerRole)
        meal.drafts.push({ ownerName, mine, dishNames: [...dishes.values()] })
      }
    }

    const confirmed = new Map()
    const meals = []
    for (const [mealType, meal] of mealData) {
      const confirmedDishes = [...meal.confirmed].map(([id, name]) => {
        confirmed.set(id, name)
        return { id, name }
      })
      if (mealType === 'breakfast' || mealType === 'dinner' || confirmedDishes.length || meal.drafts.length) {
        meals.push({ mealType, confirmedDishes, draftOrders: meal.drafts })
      }
    }
    return {
      date, cookName: cleanName(cook && cook.assignment && cook.assignment.displayName), meals,
      ...await shoppingSummary(pairId, date, confirmed, record)
    }
  }

  return async function kitchenOverview(event, openId) {
    invalid(event.op === 'ranking' || event.op === 'today')
    const member = await memberOf(db, openId)
    const current = now()
    const date = chinaDate(current)
    if (event.op === 'today') return today(member, openId, date)
    return ranking(member.pairId, chinaDate(current - (DAYS_IN_RANKING - 1) * ONE_DAY), date)
  }
}

module.exports = { createKitchenOverview }

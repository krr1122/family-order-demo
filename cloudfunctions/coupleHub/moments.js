'use strict'

const crypto = require('crypto')

const MOMENTS = 'bubu_moments'
const FAVORITES = 'bubu_favorites'
const PAGE_SIZE = 30
const MAX_SKIP = 3000
const FAVORITES_LIMIT = 100
const isMember = (role) => role === 'cook' || role === 'order'

function createMoments({
  db, withTransaction, time, check, invalid, fetchDoc, recordKey, memberOf,
  memberName, addActivity, dishCollection
}) {
  const keyFor = (member, bucket, id) => recordKey(member.pairId, bucket, id)
  const identity = (member) => ({
    actorMemberId: member.role,
    actorName: memberName(member, member.role)
  })
  function readText(value, max, allowEmpty) {
    if (allowEmpty && value === undefined) return ''
    invalid(typeof value === 'string' && value.length <= max * 2)
    const clean = value.trim()
    invalid((allowEmpty || clean.length > 0) && [...clean].length <= max &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(clean))
    return clean
  }
  function validId(id, max = 160) {
    invalid(typeof id === 'string' && id.length > 0 && id.length <= max && id.trim() === id)
    return id
  }
  function publicEntry(row, member) {
    const likes = new Set((Array.isArray(row.likedBy) ? row.likedBy : [])
      .filter((role) => isMember(role) && role !== row.actorMemberId))
    const view = {
      _id: row.logicalId, type: row.type, actorName: row.actorName,
      actorMemberId: row.actorMemberId, text: row.text, createdAt: row.createdAt,
      likedByMe: likes.has(member.role), likeCount: likes.size,
      canLike: row.actorMemberId !== member.role
    }
    if (row.type === 'review') {
      view.dishId = row.dishId
      view.dishName = row.dishName
      view.rating = row.rating
    }
    return view
  }
  const favoriteView = (row) => ({
    dishId: row.dishId, dishName: row.dishName, actorName: row.actorName,
    actorMemberId: row.actorMemberId, createdAt: row.createdAt
  })

  async function getDish(handle, member, dishId) {
    const dish = await fetchDoc(handle, dishCollection, keyFor(member, 'dishes', dishId))
    check(dish && dish.pairId === member.pairId && dish.isActive !== false,
      'DISH_NOT_FOUND', '这道菜已下架，请刷新菜品列表')
    return dish
  }

  function recent(collection, member) {
    return db.collection(collection).where({ pairId: member.pairId })
      .orderBy('createdAt', 'desc').orderBy('_id', 'asc')
  }

  async function list(event, openId) {
    const member = await memberOf(db, openId)
    const skip = event.skip === undefined ? 0 : event.skip
    const favoriteSkip = event.favoriteSkip === undefined ? 0 : event.favoriteSkip
    invalid(Number.isSafeInteger(skip) && skip >= 0 && skip <= MAX_SKIP)
    invalid(Number.isSafeInteger(favoriteSkip) && favoriteSkip >= 0 && favoriteSkip <= MAX_SKIP)
    const [posts, starred] = await Promise.all([
      recent(MOMENTS, member).skip(skip).limit(PAGE_SIZE + 1).get(),
      recent(FAVORITES, member).skip(favoriteSkip).limit(FAVORITES_LIMIT).get()
    ])
    const rows = posts.data || []
    const favorites = starred.data || []
    return {
      entries: rows.slice(0, PAGE_SIZE).map((row) => publicEntry(row, member)),
      favorites: favorites.map(favoriteView),
      limit: PAGE_SIZE,
      hasMore: rows.length > PAGE_SIZE && skip + PAGE_SIZE <= MAX_SKIP,
      favoritesHasMore: favorites.length === FAVORITES_LIMIT && favoriteSkip + FAVORITES_LIMIT <= MAX_SKIP
    }
  }

  async function favorite(event, openId) {
    const dishId = validId(event.dishId)
    invalid(typeof event.liked === 'boolean')
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      const id = keyFor(member, FAVORITES, JSON.stringify([member.role, dishId]))
      const ref = tx.collection(FAVORITES).doc(id)
      const previous = await fetchDoc(tx, FAVORITES, id)
      if (previous) {
        check(previous.pairId === member.pairId && previous.actorMemberId === member.role,
          'NOT_FOUND', '未找到这条收藏')
      }
      if (!!previous === event.liked) return { changed: false, liked: event.liked }
      if (!event.liked) {
        await ref.remove()
        await addActivity(tx, member, 'space', 'unfavorite', previous.dishName)
      } else {
        const dish = await getDish(tx, member, dishId)
        await ref.set({ data: {
          pairId: member.pairId, dishId, dishName: dish.name, ...identity(member), createdAt: time()
        } })
        await addActivity(tx, member, 'space', 'favorite', dish.name)
      }
      return { changed: true, liked: event.liked }
    })
  }

  async function createPost(event, openId) {
    const review = event.op === 'review'
    const text = readText(event.text, review ? 400 : 240, review)
    const dishId = review ? validId(event.dishId) : null
    if (review) invalid(Number.isInteger(event.rating) && event.rating >= 1 && event.rating <= 5)
    // Keep the same logical entry through a CloudBase transaction retry.
    const logicalId = crypto.randomBytes(16).toString('hex')
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      const dish = review ? await getDish(tx, member, dishId) : null
      const row = {
        pairId: member.pairId, logicalId, type: review ? 'review' : 'mood',
        ...identity(member), text, likedBy: [], createdAt: time()
      }
      if (review) Object.assign(row, { dishId, dishName: dish.name, rating: event.rating })
      await tx.collection(MOMENTS).doc(keyFor(member, MOMENTS, logicalId)).set({ data: row })
      // Mood and review body stay in the couple space, not general activity.
      await addActivity(tx, member, 'space', row.type, review ? dish.name : '')
      return { changed: true, entry: publicEntry(row, member) }
    })
  }

  async function like(event, openId) {
    const entryId = validId(event.entryId, 32)
    invalid(/^[a-f0-9]{32}$/.test(entryId) && typeof event.liked === 'boolean')
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      const id = keyFor(member, MOMENTS, entryId)
      const row = await fetchDoc(tx, MOMENTS, id)
      check(row && row.pairId === member.pairId && isMember(row.actorMemberId),
        'NOT_FOUND', '未找到这条动态')
      check(row.actorMemberId !== member.role, 'OWN_POST', '可以给搭档的动态点爱心')
      const prior = publicEntry(row, member)
      if (prior.likedByMe === event.liked) return { changed: false, entry: prior }
      const likedBy = event.liked ? [member.role] : []
      await tx.collection(MOMENTS).doc(id).update({ data: { likedBy } })
      if (event.liked) await addActivity(tx, member, 'space', 'like', row.type === 'mood' ? '搭档的心情' : '搭档的菜品评价')
      else await addActivity(tx, member, 'space', 'unlike', row.type === 'mood' ? '搭档的心情' : '搭档的菜品评价')
      return { changed: true, entry: publicEntry({ ...row, likedBy }, member) }
    })
  }

  return function moments(event, openId) {
    switch (event.op) {
      case 'list': return list(event, openId)
      case 'favorite': return favorite(event, openId)
      case 'review':
      case 'mood': return createPost(event, openId)
      case 'like': return like(event, openId)
      default: return invalid(false)
    }
  }
}

module.exports = { createMoments }

'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const me = { paired: true, pairId: 'p', memberId: 'order' }
const dish = { _id: 'd', name: '番茄炒蛋' }
const mood = { _id: 'm', type: 'mood', text: '今天好开心', actorName: '小一', actorMemberId: 'cook', canLike: true, likedByMe: false, likeCount: 0 }
const review = { _id: 'r', type: 'review', text: '真好吃', dishName: dish.name, rating: 5, actorName: '布布', actorMemberId: 'order', canLike: false, likedByMe: false, likeCount: 1 }
const fav = { dishId: 'd', dishName: '番茄炒蛋', actorName: '小一', actorMemberId: 'cook' }
const tap = (dataset) => ({ currentTarget: { dataset } })
const typed = (value) => ({ detail: { value } })

function fake(account = me, handlers = {}) {
  let page
  let current = account
  const calls = []
  const toast = []
  const route = []
  const app = {
    globalData: { db: {} },
    getAccount: () => current,
    fetchAllCloudDishes: async () => [dish, { _id: 'retired', name: '旧菜', isActive: false }],
    decorateDishes: (dishes) => dishes.map(d => ({ ...d, displayImage: '/file.jpg' })),
    coupleAction(action, payload) {
      assert.equal(action, 'moments')
      calls.push(JSON.parse(JSON.stringify(payload)))
      return handlers[payload.op]?.(payload) || Promise.resolve({ entries: [mood, review], favorites: [fav] })
    }
  }
  const filename = path.join(__dirname, '../miniprogram/pages/moments/moments.js')
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    getApp: () => app,
    Page: value => { page = value },
    wx: { showToast: value => toast.push(value), navigateTo: value => route.push(value), stopPullDownRefresh() {} }
  }, { filename })
  page.setData = patch => Object.assign(page.data, patch)
  return { page, calls, route, toast, setAccount: value => { current = value } }
}

test('unpaired visitors see the gate without reads or edits', async () => {
  const { page, calls, route } = fake({ paired: false })
  await page.onShow()
  page.inputMood(typed('test'))
  await page.publishMood()
  page.goCouple()
  assert.equal(page.data.paired, false)
  assert.equal(calls.length, 0)
  assert.equal(route[0].url, '/pages/couple/couple')
})

test('both members by name, exact favorites, visible-dish picker, and filters', async () => {
  const { page } = fake()
  await page.onShow()
  assert.equal(page.data.paired, true)
  assert.deepEqual(Array.from(page.data.dishes, d => d.name), ['番茄炒蛋'])
  assert.equal(page.data.favorites[0].people, '小一 喜欢')
  assert.equal(page.data.favorites[0].displayImage, '/file.jpg')
  assert.equal(page.data.visibleEntries.length, 2)
  page.chooseFilter(tap({ key: 'review' }))
  assert.equal(page.data.visibleEntries[0].actorName, '布布')
  assert.equal(page.data.visibleEntries[0].stars, '★★★★★')
  assert.equal(page.data.visibleEntries[0].mine, true)
  assert.equal(page.data.visibleEntries[0].canLike, false)
})

test('post review then clear successful form and keep failed drafts', async () => {
  const { page, calls } = fake(me, {
    review: async () => ({ changed: true }),
    mood: async () => { throw new Error('离线') }
  })
  await page.onShow()
  page.selectReviewDish(typed('0'))
  page.chooseRating(tap({ rating: 5 }))
  page.inputReview(typed(' 很好吃 '))
  await page.publishReview()
  assert.deepEqual(calls[1], { op: 'review', dishId: 'd', rating: 5, text: '很好吃' })
  assert.equal(page.data.rating, 0)
  assert.equal(page.data.reviewText, '')
  page.inputMood(typed(' 今天呢 '))
  await page.publishMood()
  assert.deepEqual(calls[3], { op: 'mood', text: '今天呢' })
  assert.equal(page.data.moodText, ' 今天呢 ')
  assert.equal(page.data.writeError, '离线')
})

test('send or remove partner heart but not own, and share a dish favorite', async () => {
  let liked = false
  let myFavorite = false
  const { page, calls } = fake(me, {
    list: async () => ({
      entries: [{ ...mood, likedByMe: liked, likeCount: liked ? 1 : 0 }, review],
      favorites: myFavorite ? [fav, { ...fav, actorMemberId: 'order', actorName: '布布' }] : [fav]
    }),
    like: async (p) => { liked = p.liked; return { changed: true } },
    favorite: async (p) => { myFavorite = p.liked; return { changed: true } }
  })
  await page.onShow()
  await page.toggleLike(tap({ id: 'r' }))
  assert.equal(calls.length, 1)
  await page.toggleLike(tap({ id: 'm' }))
  assert.deepEqual(calls[1], { op: 'like', entryId: 'm', liked: true })
  assert.equal(page.data.visibleEntries[0].likeCount, 1)
  await page.toggleLike(tap({ id: 'm' }))
  assert.deepEqual(calls[3], { op: 'like', entryId: 'm', liked: false })
  page.selectFavoriteDish(typed('0'))
  await page.toggleFavorite(tap({}))
  assert.deepEqual(calls[5], { op: 'favorite', dishId: 'd', liked: true })
  assert.equal(page.data.favoriteMine, true)
  assert.equal(page.data.favorites[0].people, '你们都爱吃')
})

test('load more keeps previous records and favorites and preserves isolation on account change', async () => {
  const { page, calls, setAccount } = fake(me, {
    list: async ({ skip, favoriteSkip }) => ({
      entries: skip ? [{ ...mood, _id: 'older' }] : [mood, review],
      favorites: favoriteSkip ? [{ ...fav, dishId: 'older-dish' }] : [fav],
      hasMore: !skip, favoritesHasMore: !favoriteSkip
    })
  })
  await page.onShow()
  await page.loadMoreEntries()
  assert.equal(calls[1].skip, 2)
  assert.equal(page.data.visibleEntries.length, 3)
  assert.equal(page.data.favorites.length, 1)
  await page.loadMoreFavorites()
  assert.equal(calls[2].favoriteSkip, 1)
  assert.equal(page.data.favorites.length, 2)
  assert.equal(page.data.visibleEntries.length, 3)
  setAccount({ paired: false })
  await page.onShow()
  assert.equal(page.data.favorites.length, 0)
  assert.equal(page.data.visibleEntries.length, 0)
})

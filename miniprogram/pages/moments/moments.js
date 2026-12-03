const app = getApp()
const LIMIT = 30
const REVIEW_LIMIT = 280
const MOOD_LIMIT = 240

function dataOf(event) { return event && event.currentTarget ? event.currentTarget.dataset : {} }
function typed(event) { return String(event && event.detail ? event.detail.value : '') }
function dayTime(value) {
  const date = new Date(value && typeof value === 'object' ? value.$date || Number(value.seconds) * 1000 : value)
  if (!value || !Number.isFinite(date.getTime())) return ''
  const clock = [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + clock
}

Page({
  data: {
    paired: false, loading: false, busy: '', readError: '', writeError: '',
    dishes: [], favorites: [], visibleEntries: [],
    hasMore: false, favoritesHasMore: false,
    formMode: 'review', filter: 'all', stars: [1, 2, 3, 4, 5],
    filters: [{ key: 'all', name: '全部' }, { key: 'review', name: '菜品评价' }, { key: 'mood', name: '心情' }],
    reviewDishIndex: 0, reviewDishId: '', reviewDishName: '', rating: 0, reviewText: '',
    favoriteDishIndex: 0, favoriteDishId: '', favoriteDishName: '',
    favoritePreviewText: '', favoriteMine: false, moodText: ''
  },

  onShow() {
    this._visible = true
    const account = app.getAccount()
    const paired = !!(account && account.paired)
    if (this._pairId !== (account && account.pairId)) {
      this._pairId = (account && account.pairId) || null
      this._entries = []; this._favorites = []
      this.setData({
        visibleEntries: [], favorites: [], dishes: [], reviewDishIndex: 0,
        reviewDishId: '', reviewDishName: '', favoriteDishIndex: 0, favoriteDishId: '',
        favoriteDishName: '', favoritePreviewText: '', favoriteMine: false,
        rating: 0, reviewText: '', moodText: '', readError: '', writeError: '',
        hasMore: false, favoritesHasMore: false, busy: ''
      })
    }
    this.setData(this._hiddenWriteFinished ? { paired, busy: '' } : { paired })
    this._hiddenWriteFinished = false
    if (paired) return this.load({ menu: true, reset: true })
  },

  onHide() { this._visible = false; this._readSequence = (this._readSequence || 0) + 1; this.setData({ loading: false }) },
  onUnload() { this._visible = false; this._readSequence = (this._readSequence || 0) + 1 },

  goCouple() { wx.navigateTo({ url: '/pages/couple/couple' }) },

  async load({ menu = false, reset = false, more = '' } = {}) {
    const account = app.getAccount()
    if (!this._visible || !account || !account.paired) return
    const seq = this._readSequence = (this._readSequence || 0) + 1
    const sameScope = () => this._visible && this._readSequence === seq && app.getAccount()?.pairId === account.pairId
    const options = {
      op: 'list',
      skip: more === 'entries' ? (this._entries || []).length : 0,
      favoriteSkip: more === 'favorites' ? (this._favorites || []).length : 0
    }
    this.setData({ loading: true, readError: '' })
    const menuTask = menu && app.globalData.db ? app.fetchAllCloudDishes(app.globalData.db)
      .then(dishes => app.decorateDishes(dishes.filter(d => d.isActive !== false)).map(d => ({
        id: d._id, name: d.name, displayImage: d.displayImage || ''
      }))) : null
    const menuResult = menuTask ? menuTask.then(data => ({ data }), () => ({ failed: true })) : null
    try {
      const result = await app.coupleAction('moments', options)
      if (!sameScope()) return
      const entries = Array.isArray(result.entries) ? result.entries : []
      const favorites = Array.isArray(result.favorites) ? result.favorites : []
      const status = {}
      if (reset || more === 'entries') {
        this._entries = more === 'entries' ? this.unique([...(this._entries || []), ...entries], x => x._id) : entries
        status.hasMore = !!result.hasMore
      }
      if (reset || more === 'favorites') {
        this._favorites = more === 'favorites' ? this.unique([...(this._favorites || []), ...favorites], x => x.dishId + ':' + x.actorMemberId) : favorites
        status.favoritesHasMore = !!result.favoritesHasMore
      }
      this.setData(status)
      this.render()
      if (menuResult) {
        const { data, failed } = await menuResult
        if (!sameScope()) return
        if (data) { this.setData({ dishes: data }); this.reconcileSelection(); this.render() }
        else if (failed) this.setData({ readError: '记录已加载，但暂时无法读取共享菜单。下拉可重试。' })
      }
    } catch (err) {
      if (sameScope()) this.setData({ readError: err.message || '加载失败，下拉可重试。' })
    } finally {
      if (sameScope()) this.setData({ loading: false })
    }
  },

  unique(rows, key) {
    const set = new Set()
    return rows.filter(row => { const k = key(row); if (set.has(k)) return false; set.add(k); return true })
  },

  refresh() { if (!this.data.busy) return this.load({ menu: true, reset: true }) },
  async onPullDownRefresh() { try { await this.refresh() } finally { wx.stopPullDownRefresh() } },
  loadMoreEntries() { if (!this.data.loading && !this.data.busy && this.data.hasMore) return this.load({ more: 'entries' }) },
  loadMoreFavorites() { if (!this.data.loading && !this.data.busy && this.data.favoritesHasMore) return this.load({ more: 'favorites' }) },

  reconcileSelection() {
    const fields = {}
    for (const field of ['review', 'favorite']) {
      const index = this.data.dishes.findIndex(d => d.id === this.data[field + 'DishId'])
      const item = this.data.dishes[index]
      fields[field + 'DishId'] = item ? item.id : ''
      fields[field + 'DishName'] = item ? item.name : ''
      fields[field + 'DishIndex'] = Math.max(0, index)
    }
    this.setData(fields)
  },

  render() {
    const account = app.getAccount()
    const memberId = account && account.memberId
    const photo = new Map((this.data.dishes || []).map(d => [d.id, d.displayImage]))
    const selected = this.data.favoriteDishId
    const groups = new Map()
    for (const row of this._favorites || []) {
      if (!groups.has(row.dishId)) groups.set(row.dishId, {
        dishId: row.dishId, dishName: row.dishName, names: [], mine: false, displayImage: photo.get(row.dishId) || ''
      })
      const info = groups.get(row.dishId)
      if (row.actorMemberId === memberId) { info.mine = true; info.names.push('我') }
      else info.names.push(row.actorName || '搭档')
    }
    const favorites = Array.from(groups.values()).map(row => ({
      ...row, people: row.names.length > 1 ? '你们都爱吃' : row.names.join('、') + ' 喜欢'
    }))
    const selectedFavorite = groups.get(selected)
    const favoritePreviewText = selectedFavorite && selectedFavorite.names.length > 1 ? '你们都爱吃' :
      selectedFavorite && !selectedFavorite.mine ? selectedFavorite.names[0] + '也喜欢' :
      selectedFavorite ? '已经收进你的列表' : '收进两个人的爱吃列表'
    const visibleEntries = (this._entries || []).filter(row => this.data.filter === 'all' || this.data.filter === row.type)
      .map(row => ({
        ...row,
        kind: row.type,
        kindLabel: row.type === 'review' ? '菜品评价' : '心情',
        actorName: row.actorMemberId === memberId ? (row.actorName || '我') : (row.actorName || '搭档'),
        mine: row.actorMemberId === memberId,
        canLike: !!row.canLike,
        stars: row.type === 'review' ? '★'.repeat(Math.max(0, Math.min(5, Number(row.rating) || 0))) : '',
        time: dayTime(row.createdAt)
      }))
    this.setData({ visibleEntries, favorites, favoriteMine: !!(selectedFavorite && selectedFavorite.mine), favoritePreviewText })
  },

  chooseForm(event) {
    const mode = dataOf(event).mode
    if (mode === 'review' || mode === 'mood') this.setData({ formMode: mode, writeError: '' })
  },
  chooseFilter(event) {
    const key = dataOf(event).key
    if (!this.data.filters.some(filter => filter.key === key)) return
    this.setData({ filter: key }); this.render()
  },
  chooseRating(event) {
    const rating = Number(dataOf(event).rating)
    if (Number.isInteger(rating) && rating >= 1 && rating <= 5) this.setData({ rating })
  },
  inputReview(event) { this.setData({ reviewText: typed(event).slice(0, REVIEW_LIMIT) }) },
  inputMood(event) { this.setData({ moodText: typed(event).slice(0, MOOD_LIMIT) }) },
  selectReviewDish(event) { this.selectDish('review', event) },
  selectFavoriteDish(event) { this.selectDish('favorite', event) },
  selectDish(field, event) {
    const index = Number(typed(event))
    const dish = this.data.dishes[index]
    if (!dish) return
    this.setData({ [field + 'DishIndex']: index, [field + 'DishId']: dish.id, [field + 'DishName']: dish.name, writeError: '' })
    this.render()
  },

  async mutate(op, payload, title, committed) {
    const account = app.getAccount()
    if (!this._visible || !account || !account.paired || this.data.busy) return
    const sameScope = () => this._visible && app.getAccount()?.pairId === account.pairId
    const token = this._mutation = {}
    this.setData({ busy: op, writeError: '' })
    try {
      const result = await app.coupleAction('moments', { op, ...payload })
      if (app.getAccount()?.pairId !== account.pairId) return
      if (committed) committed(result)
      if (!sameScope()) return
      if (title) wx.showToast({ title, icon: 'none' })
      await this.load({ reset: true })
    } catch (err) {
      if (sameScope()) {
        const message = err.message || '没有保存成功，请重试。'
        this.setData({ writeError: message })
        wx.showToast({ title: message, icon: 'none' })
      }
    } finally {
      if (this._mutation === token && app.getAccount()?.pairId === account.pairId) {
        if (this._visible) this.setData({ busy: '' })
        else this._hiddenWriteFinished = true
      }
    }
  },

  publishReview() {
    const { reviewDishId: dishId, rating, reviewText } = this.data
    if (!dishId || !rating) return
    return this.mutate('review', { dishId, rating, text: reviewText.trim() }, '评价已发表', () => {
      this.setData({ reviewText: '', rating: 0 })
    })
  },
  publishMood() {
    const text = this.data.moodText.trim()
    if (!text) return
    return this.mutate('mood', { text }, '心情已留给对方', () => this.setData({ moodText: '' }))
  },
  toggleFavorite(event) {
    const dishId = dataOf(event).id || this.data.favoriteDishId
    if (!dishId) return
    const favorite = this.data.favorites.find(f => f.dishId === dishId)
    return this.mutate('favorite', { dishId, liked: !(favorite && favorite.mine) })
  },
  toggleLike(event) {
    const entryId = dataOf(event).id
    const row = this.data.visibleEntries.find(e => e._id === entryId)
    if (!row || !row.canLike || row.mine) return
    return this.mutate('like', { entryId, liked: !row.likedByMe })
  }
})

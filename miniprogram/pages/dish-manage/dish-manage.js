const app = getApp()
const isCloudImage = id => typeof id === 'string' && id.indexOf('cloud://') === 0

Page({
  data: {
    sections: [],
    loading: true,
    filterTab: 'all',
    searchKeyword: '',
    tabs: [
      { key: 'all', name: '全部' }, { key: 'home', name: '家常菜' }, { key: 'staple', name: '主食' },
      { key: 'fruit', name: '水果' }, { key: 'drink', name: '饮品' }, { key: 'dessert', name: '甜品' }, { key: 'snack', name: '小吃' }
    ]
  },

  onLoad() {
    if (!app.canEnterKitchen()) return
  },

  onShow() {
    if (!app.canEnterKitchen()) return
    if (typeof this.getTabBar === 'function' && this.getTabBar()) this.getTabBar().setData({ selected: 3 })
    this.loadDishes()
  },

  onPullDownRefresh() {
    return this.loadDishes().finally(() => wx.stopPullDownRefresh())
  },

  switchFilter(e) {
    this.setData({ filterTab: e.currentTarget.dataset.tab })
    this.applyFilter(this.allDishes)
  },

  onSearchInput(e) {
    this.setData({ searchKeyword: e.detail.value })
    this.applyFilter(this.allDishes)
  },

  clearSearch() {
    this.setData({ searchKeyword: '' })
    this.applyFilter(this.allDishes)
  },

  async loadDishes() {
    if (!app.canEnterKitchen()) return
    const seq = this._loadSeq = (this._loadSeq || 0) + 1
    const account = app.getAccount()
    const current = () => {
      const latest = app.getAccount()
      return this._loadSeq === seq && (account && account.pairId) === (latest && latest.pairId) &&
        (account && account.openId) === (latest && latest.openId)
    }
    const stored = app.getStorageSync('dishes') || []
    this.allDishes = stored.map(dish => Object.assign({}, dish))
    this.applyFilter(this.allDishes)
    this.setData({ loading: !this.allDishes.length && !!app.globalData.cloudReady })
    try {
      if (app.globalData.cloudSyncPromise) await app.globalData.cloudSyncPromise
      if (!current()) return
      if (app.globalData.cloudReady && app.globalData.db) {
        const fresh = await app.fetchAllCloudDishes(app.globalData.db)
        if (!Array.isArray(fresh)) throw new Error('无效的菜品列表')
        if (!current()) return
        // 已删除的菜来自权威快照：即使空列表也不能复用缓存。
        this.allDishes = fresh.map(dish => {
          const copy = Object.assign({}, dish)
          if (isCloudImage(copy.imageFileId)) delete copy.imageUrl
          return copy
        })
        app.saveDishes(this.allDishes)
        this.applyFilter(this.allDishes)
        app.globalData.needRefresh = false
      }
    } catch (error) {
      if (current() && !this._changing) wx.showToast({ title: '同步失败，显示本机缓存', icon: 'none' })
    } finally {
      if (current()) {
        this.setData({ loading: false })
        this.resolveImageUrls(current)
      }
    }
  },

  applyFilter(dishes) {
    const view = app.decorateDishes((dishes || []).map(d => Object.assign({}, d)))
    view.forEach(dish => { if (isCloudImage(dish.imageBase64)) delete dish.imageBase64 })
    this.setData({ sections: app.buildManageSections(view, this.data.filterTab, this.data.searchKeyword) })
  },

  async resolveImageUrls(current) {
    if (!app.globalData.cloudReady) return
    const files = Array.from(new Set((this.allDishes || []).filter(d => d.isActive !== false).map(d => d.imageFileId).filter(isCloudImage)))
    const urls = new Map()
    for (let i = 0; i < files.length && current(); i += 50) {
      try {
        const result = await app.dishImageUrls(files.slice(i, i + 50))
        ;(result.fileList || []).forEach(file => {
          if (file.status === 0 && file.tempFileURL) urls.set(file.fileID, file.tempFileURL)
        })
      } catch (error) {
        console.warn('菜品图片暂未加载', error)
      }
    }
    if (!current() || !urls.size) return
    // 签名 URL 有时效，只更新本页显示，不回写永久缓存。
    this.allDishes = this.allDishes.map(d => urls.has(d.imageFileId) ? Object.assign({}, d, { imageUrl: urls.get(d.imageFileId) }) : d)
    this.applyFilter(this.allDishes)
  },

  addDish() {
    if (!app.canEnterKitchen()) return
    wx.navigateTo({ url: '/pages/dish-edit/dish-edit' })
  },

  editDish(e) {
    if (!app.canEnterKitchen()) return
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: '/pages/dish-edit/dish-edit?id=' + encodeURIComponent(id) })
  },

  deleteDish(e) {
    const { id, name } = e.currentTarget.dataset
    if (!id || this._changing || !app.canEnterKitchen()) return
    wx.showModal({
      title: '确认删除', content: '确定要删除「' + name + '」吗？',
      success: async result => {
        if (!result.confirm || this._changing || !app.canEnterKitchen()) return
        this._changing = true
        this._loadSeq = (this._loadSeq || 0) + 1
        try {
          if (app.globalData.cloudReady && app.globalData.db) {
            await app.globalData.db.collection('dishes').doc(id).update({
              data: { isActive: false, updateTime: new Date().toISOString() }
            })
          }
          const dishes = app.getStorageSync('dishes') || []
          const updated = dishes.map(d => d._id === id ? Object.assign({}, d, { isActive: false }) : d)
          if (app.saveDishes(updated) === false && !app.globalData.cloudReady) throw new Error('本机保存失败')
          app.globalData.needRefresh = true
          wx.showToast({ title: '已删除', icon: 'success' })
          await this.loadDishes()
        } catch (error) {
          wx.showToast({ title: '删除失败，请重试', icon: 'none' })
        } finally {
          this._changing = false
        }
      }
    })
  },

  // 增量恢复，不覆盖对方上传的图片、价格或其他自定义字段。
  async initData() {
    if (this._changing || !app.canEnterKitchen()) return
    this._changing = true
    this._loadSeq = (this._loadSeq || 0) + 1
    wx.showLoading({ title: '恢复中...' })
    try {
      const defaults = app.buildDefaultDishes()
      let count = 0
      if (app.globalData.cloudReady && app.globalData.db) {
        const result = await app.coupleAction('restoreDishes', { dishes: defaults })
        count = (result.created || 0) + (result.restored || 0)
      } else {
        const existing = (app.getStorageSync('dishes') || []).map(d => Object.assign({}, d))
        const byId = new Map(existing.map(d => [d._id, d]))
        defaults.forEach(d => {
          const current = byId.get(d._id)
          if (!current) { existing.push(d); byId.set(d._id, d); count++ }
          else if (current.isActive === false) { current.isActive = true; current.updateTime = new Date().toISOString(); count++ }
        })
        if (app.saveDishes(existing) === false) throw new Error('本机保存失败')
      }
      app.globalData.needRefresh = true
      wx.hideLoading()
      wx.showToast({ title: count ? '已恢复 ' + count + ' 道' : '默认菜品已齐全', icon: 'success' })
      await this.loadDishes()
    } catch (error) {
      wx.hideLoading()
      wx.showToast({ title: '恢复未完成，请重试', icon: 'none' })
      await this.loadDishes()
    } finally {
      this._changing = false
    }
  }
})

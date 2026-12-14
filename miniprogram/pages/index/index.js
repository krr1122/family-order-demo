// 【本文件说明】
// // 菜单页逻辑：菜品加载/搜索/菜系筛选、加入点单选日期与餐次、待办红点。
// 【1.4.0 变更】onLoad 里按机型算导航栏高度 navBarHeight = 状态栏 + 44px。
const app = getApp()

Page({
  data: {
    navBarHeight: 64,     // 导航栏块高(状态栏+44px)，onLoad 里按机型算
    dishes: [],
    showFavorites: false,
    favoriteIds: {},
    loading: true,
    searchKeyword: '',
    // 餐次不再参与筛选，只在「加入点单」时打标签（key 沿用 breakfast 兼容历史数据）
    pickerMeal: 'breakfast',
    currentCuisine: 'all',
    cuisines: [
      { key: 'all', name: '全部' },
      { key: 'fruit', name: '水果' },
      { key: 'drink', name: '饮品' },
      { key: 'staple', name: '主食' },
      { key: 'dessert', name: '甜品' },
      { key: 'home', name: '家常菜' },
      { key: 'snack', name: '小吃' }
    ],
    showDatePicker: false,
    pickerDate: '',
    pendingDish: null
  },

  onLoad() {
    if (!app.canEnterKitchen()) return
    // 导航栏块高 = 状态栏 + 44px（微信标准）；顶栏块高由原样式撑开，
    // 两块加起来 = 原来那块棕色的大小，图片已按这个高度预先裁好
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      this.setData({ navBarHeight: (info.statusBarHeight || 20) + 44 })
    } catch (e) {}
    // 隐私协议：首次进入时弹出原生对话框
    if (!app.globalData.cloudConfigured && !app.globalData.privacyAgreed) {
      this.showPrivacyModal()
    }
    this.loadDishes()
  },

  // 隐私协议：使用微信原生弹窗（系统级，永远在最顶层，不会被遮挡）
  showPrivacyModal() {
    var that = this
    wx.showModal({
      title: '隐私保护提示',
      content: '一二布布厨房将使用以下信息为您服务：\n\n1. 云数据库：存储菜品和订单数据\n2. 云存储：存储菜品图片\n3. 设备标识：区分不同用户\n4. 内容安全：通过微信官方API检测发布内容合规性\n\n数据仅存储于您的微信云开发环境中，不会用于任何商业目的。',
      confirmText: '同意',
      cancelText: '拒绝',
      success: function(res) {
        if (res.confirm) {
          app.agreePrivacy()
        } else {
          app.rejectPrivacy()
        }
      }
    })
  },

  // 换成另一个角色，回到角色选择首页
  switchRole() {
    wx.reLaunch({ url: '/pages/home/home' })
  },

  openAssistant() {
    if (!app.canEnterKitchen()) return
    wx.navigateTo({ url: '/pages/assistant/assistant' })
  },

  onShow() {
    if (!app.canEnterKitchen()) return
    if (app.globalData.menuMeal) {
      this._mealTarget=app.globalData.menuMeal
      app.globalData.menuMeal=null
    }
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 })
    }
    this.setData({ showFavorites: !!app.globalData.cloudReady })
    this.loadDishes()
    this.refreshFavorites()
  },

  async refreshFavorites() {
    var account = app.getAccount()
    if (!account || !account.paired) return
    var seq = this._favoritesSeq = (this._favoritesSeq || 0) + 1
    try {
      var result = await app.coupleAction('moments', { op: 'list' })
      var current = app.getAccount()
      if (seq !== this._favoritesSeq || !current || account.pairId !== current.pairId ||
          account.memberId !== current.memberId) return
      var favorites = {}
      ;(result.favorites || []).forEach(function (favorite) {
        if (favorite.actorMemberId === account.memberId) favorites[favorite.dishId] = true
      })
      this.setData({ favoriteIds: favorites })
    } catch (err) {
      // Menu remains usable if social sync is temporarily unavailable.
    }
  },

  async toggleFavorite(event) {
    if (this._favoriteBusy || !app.globalData.cloudReady) return
    var dishId = event.currentTarget.dataset.id
    if (!dishId) return
    var liked = !this.data.favoriteIds[dishId]
    this._favoriteBusy = true
    this._favoritesSeq = (this._favoritesSeq || 0) + 1
    try {
      await app.coupleAction('moments', { op: 'favorite', dishId: dishId, liked: liked })
      var current = Object.assign({}, this.data.favoriteIds)
      if (liked) current[dishId] = true
      else delete current[dishId]
      this.setData({ favoriteIds: current })
      wx.showToast({ title: liked ? '已加入喜欢' : '已取消喜欢', icon: 'none' })
    } catch (err) {
      wx.showToast({ title: err.message || '没能保存，请重试', icon: 'none' })
    } finally {
      this._favoriteBusy = false
    }
  },

  // 加载所有菜品（先展示本地缓存，后台异步拉云端）
  // useLocal=true 时仅从本地 Storage 重新加载（用于切换筛选等场景，不拉云端）
  async loadDishes(useLocal) {
    this.allDishes = app.getStorageSync('dishes') || []
    this.filterDishes()
    this.setData({ loading: false })
    if (useLocal || this._loadingDishes || !app.globalData.cloudReady) {
      this.resolveImageUrls()
      return
    }
    this._loadingDishes = true
    try {
      await app.globalData.cloudSyncPromise
      this.allDishes = await app.fetchAllCloudDishes(app.globalData.db)
      app.saveDishes(this.allDishes)
      this.filterDishes()
      this.resolveImageUrls()
    } catch (err) {
      wx.showToast({ title: '菜单同步失败，可下拉重试', icon: 'none' })
      this.resolveImageUrls()
    } finally {
      this._loadingDishes = false
    }
  },

  // 从本地缓存加载（备用方案）
  loadFromLocal() {
    this.allDishes = app.ensureLocalDishes()
    this.filterDishes()
    this.setData({ loading: false })
    this.resolveImageUrls()
  },

  // 搜索输入
  onSearchInput(e) {
    this.setData({ searchKeyword: e.detail.value })
    this.filterDishes()
  },

  // 清除搜索
  clearSearch() {
    this.setData({ searchKeyword: '' })
    this.filterDishes()
  },

  // 切换左侧菜系分类
  switchCuisine(e) {
    var key = e.currentTarget.dataset.key
    if (key === this.data.currentCuisine) return
    this.setData({ currentCuisine: key })
    this.filterDishes()
  },

  // 按 菜系 + 搜索关键词 筛选菜品（餐次不参与筛选）
  filterDishes() {
    var kw = this.data.searchKeyword
    var cuisine = this.data.currentCuisine
    var dishes = (this.allDishes || []).filter(function (d) {
      if (d.isActive === false) return false
      // 老数据没有 cuisine 字段，按菜名猜一个，猜不出算「家常菜」
      if (cuisine !== 'all' && (d.cuisine || app.guessCuisine(d.name)) !== cuisine) return false
      return true
    })
    if (kw && kw.trim()) {
      dishes = app.searchDishes(dishes, kw)
    }
    var selected = (this.data.cuisines || []).find(function (item) { return item.key === cuisine })
    this.setData({ dishes: app.decorateDishes(dishes), currentCuisineName: selected ? selected.name : '全部菜品' })
  },

  // 将 cloud:// 图片文件ID转为临时URL（解决非创建者无法查看图片的问题）
  resolveImageUrls() {
    if (!app.globalData.cloudReady) return
    // 防止重入：正在解析时不重复发起请求
    // 处理所有菜品（而非仅当前Tab显示的），确保切换Tab后图片也能显示
    var allDishes = this.allDishes || []
    var fileIds = []
    var seen = {}
    allDishes.forEach(function (d) {
      if (d.imageFileId && d.imageFileId.indexOf('cloud://') === 0 && !seen[d.imageFileId]) {
        seen[d.imageFileId] = true
        fileIds.push(d.imageFileId)
      }
    })
    if (fileIds.length === 0) return
    var imageSeq = (this._imageSeq || 0) + 1
    this._imageSeq = imageSeq

    var that = this
    // 分批请求，每批最多50个（微信API限制）
    var BATCH = 50
    var batches = []
    for (var i = 0; i < fileIds.length; i += BATCH) {
      batches.push(fileIds.slice(i, i + BATCH))
    }
    console.log('[一二布布厨房] resolveImageUrls: 共 ' + fileIds.length + ' 个图片，分 ' + batches.length + ' 批请求')

    var allUrlMap = {}
    var batchPromises = batches.map(function (batch) {
      return new Promise(function (resolve) {
        app.dishImageUrls(batch).then(function (res) {
            if (res.fileList) {
              res.fileList.forEach(function (f) {
                if (f.tempFileURL && f.status === 0) allUrlMap[f.fileID] = f.tempFileURL
              })
            }
            resolve()
        }).catch(function () { resolve() })
      })
    })

    Promise.all(batchPromises).then(function () {
      if (that._imageSeq !== imageSeq) return
      // 1. 更新 allDishes（确保切换Tab后图片也能显示）
      var allDishes = that.allDishes || []
      allDishes.forEach(function (d) {
        if (d.imageFileId && allUrlMap[d.imageFileId]) {
          d.imageUrl = allUrlMap[d.imageFileId]
        }
      })
      // 2. 重新筛选以更新当前显示
      that.filterDishes()
      // 3. 缓存 imageUrl 到 Storage
      console.log('[一二布布厨房] 已解析并缓存 ' + Object.keys(allUrlMap).length + ' 个图片URL')
    })
  },



  // 下拉刷新
  onPullDownRefresh() {
    this.loadDishes().then(() => {
      wx.stopPullDownRefresh()
    })
  },

  // 预览菜品图片
  previewImage(e) {
    const { url } = e.currentTarget.dataset
    if (!url) return
    wx.previewImage({
      current: url,
      urls: [url]
    })
  },

  // 加入购物车：点击购物车图标，弹出日期选择器
  addToOrder(e) {
    var dishId = e.currentTarget.dataset.id
    var dishName = e.currentTarget.dataset.name
    var dishPrice = e.currentTarget.dataset.price || 0

    // 默认今天
    var now = new Date()
    var y = now.getFullYear()
    var m = String(now.getMonth() + 1).padStart(2, '0')
    var d = String(now.getDate()).padStart(2, '0')
    var today = y + '-' + m + '-' + d

    this.setData({
      showDatePicker: true,
      pickerDate: today,
      pickerMeal: this._mealTarget && this._mealTarget.session===app._sessionVersion &&
        this._mealTarget.date===today && this._mealTarget.meal==='dinner' ? 'dinner' : 'breakfast',
      pendingDish: { dishId: dishId, name: dishName, price: dishPrice }
    })
  },

  // 切换餐次（午餐 / 晚餐）
  onPickMeal(e) {
    var meal = e.currentTarget.dataset.meal
    if (meal && meal !== this.data.pickerMeal) {
      this.setData({ pickerMeal: meal })
    }
  },

  // 日期选择器变化
  onPickerDateChange(e) {
    this.setData({ pickerDate: e.detail.value })
  },

  // 阻止事件冒泡（弹窗内部使用）
  stopPropagation() {},

  // 取消日期选择
  cancelDatePicker() {
    this.setData({ showDatePicker: false, pendingDish: null })
  },

  // 确认加入购物车
  async confirmAddToOrder() {
    if (this._addingOrder || !app.canEnterKitchen()) return
    var pending = this.data.pendingDish
    var orderDate = this.data.pickerDate
    if (!pending || !orderDate) {
      this.cancelDatePicker()
      return
    }

    var dishId = pending.dishId
    var dishName = pending.name
    var dishPrice = pending.price || 0
    var mealType = this.data.pickerMeal || 'breakfast'

    if (app.globalData.cloudReady) {
      this._addingOrder = true
      try {
        var result = await app.coupleAction('appendOrderDish', {
          date: orderDate, mealType: mealType, dishId: dishId
        })
        app.cacheOrderResult(result)
        app.globalData.needRefreshOrders = true
        wx.showToast({ title: result.reopened ? '已加入，请重新确认点单' : result.changed === false ? '该菜已在点单中' : '已加入点单', icon: 'none' })
        this.cancelDatePicker()
      } catch (err) {
        wx.showToast({ title: err.message || '未能加入，请重试', icon: 'none' })
      } finally {
        this._addingOrder = false
      }
      return
    }

    // 检查该日期是否已经有未确认的订单
    var localOrders = app.getStorageSync('orders') || []
    var existingOrder = null
    for (var i = 0; i < localOrders.length; i++) {
      if (localOrders[i].date === orderDate && localOrders[i].mealType === mealType && !localOrders[i].confirmed) {
        existingOrder = localOrders[i]
        break
      }
    }

    if (existingOrder) {
      // 检查是否已包含此菜品
      var alreadyAdded = false
      for (var j = 0; j < existingOrder.dishes.length; j++) {
        if (existingOrder.dishes[j].dishId === dishId) {
          alreadyAdded = true
          break
        }
      }
      if (alreadyAdded) {
        wx.showToast({ title: dishName + ' 已在点单中', icon: 'none' })
        this.cancelDatePicker()
        return
      }
      // 追加到已有订单
      existingOrder.dishes.push({ dishId: dishId, name: dishName, price: dishPrice })
      existingOrder.totalPrice = app.sumOrderTotal(existingOrder.dishes)
      app.setStorageSync('orders', localOrders)
    } else {
      // 创建新订单
      var newOrder = {
        date: orderDate,
        mealType: mealType,
        dishes: [{ dishId: dishId, name: dishName, price: dishPrice }],
        totalPrice: dishPrice,
        createTime: new Date().toISOString()
      }
      localOrders.push(newOrder)
      app.setStorageSync('orders', localOrders)
    }

    // 标记通知其他设备刷新
    app.globalData.needRefreshOrders = true

    // 显示成功提示（含日期信息）
    var now = new Date()
    var y = now.getFullYear()
    var m = String(now.getMonth() + 1).padStart(2, '0')
    var d = String(now.getDate()).padStart(2, '0')
    var today = y + '-' + m + '-' + d
    var dateLabel = (orderDate === today) ? '今日' : orderDate
    wx.showToast({ title: '已加入 ' + dateLabel + ' ' + dishName, icon: 'none' })
    this.cancelDatePicker()
  },

  // 打开隐私政策详情页
  openPrivacyPage() {
    wx.showModal({
      title: '隐私保护指引',
      content: '一二布布厨房小程序收集以下信息用于提供服务：\n\n1. 云数据库：存储菜品和订单数据，支持多设备同步\n2. 云存储：存储菜品图片\n3. 设备标识：区分不同用户\n4. 内容安全：通过微信官方API检测发布内容的合规性\n\n我们不会收集您的个人信息，不会将数据用于任何商业目的。数据仅存储于您的微信云开发环境中，您可随时删除。',
      showCancel: false,
      confirmText: '我知道了'
    })
  }
})

// 云模式只通过 coupleHub 访问按伴侣隔离的数据；空环境 ID 开启独立的本机演示。
const CLOUD_ENV_ID = ''
const MENU = require('./config/menu.js')
const dishPhotos = require('./config/dish-photos.js')
const kitchenDb = require('./services/kitchen-db.js')
const scopedKeys = ['dishes', 'orders', 'pendingDeletions', 'shoppingPicked', 'cookTimers', 'assistantSmartMode']

const food = require('./utils/food')
App({
  food,
  onLaunch: function () {
    this._sessionVersion = 0
    this.globalData = {
      account: null,
      db: null,
      cloudConfigured: !!CLOUD_ENV_ID,
      cloudInitialized: false,
      cloudReady: false,
      cloudSyncPromise: null,
      privacyAgreed: !!wx.getStorageSync('privacyAgreed'),
      needRefresh: false,
      needRefreshOrders: false,
      defaultDishes: MENU
    }
    if (!CLOUD_ENV_ID) {
      this.ensureLocalDishes()
      return
    }
    if (!wx.cloud) return
    try {
      wx.cloud.init({ env: CLOUD_ENV_ID, traceUser: true })
      this.globalData.cloudInitialized = true
    } catch (err) {
      console.warn('云开发初始化失败', err.errMsg || err.message)
    }
  },

  getAccount: function () { return this.globalData.account },

  // Only this Mini Program is signed out; WeChat and the couple binding remain unchanged.
  clearSession: function () {
    this._sessionVersion = (this._sessionVersion || 0) + 1
    this._orderSnapshot = (this._orderSnapshot || 0) + 1
    wx.removeStorageSync('coupleSignedInV2')
    var that = this
    if (this.getAccount()) scopedKeys.filter(function (key) { return key !== 'assistantSmartMode' }).forEach(function (key) { that.removeStorageSync(key) })
    this.globalData.account = null
    this.globalData.db = null
    this.globalData.cloudReady = false
    this.globalData.cloudSyncPromise = null
    this.globalData.assistantDishDraft = null
    this._lastKitchenOrder = null
    this._lastSavedKitchenDish = null
    this.globalData.needRefresh = false
    this.globalData.needRefreshOrders = false
  },

  coupleAction: async function (action, payload) {
    if (!this.globalData.privacyAgreed) throw new Error('请先阅读并同意隐私说明')
    if (!this.globalData.cloudInitialized) throw new Error('微信云开发未就绪，请检查云环境设置')
    var sessionVersion = this._sessionVersion
    var res
    try {
      res = await wx.cloud.callFunction({
        name: 'coupleHub',
        data: Object.assign({}, payload || {}, { action: action })
      })
    } catch (err) {
      throw new Error('云端连接失败，请稍后重试或检查 coupleHub 是否已部署')
    }
    if (this._sessionVersion !== sessionVersion) {
      var staleSession = new Error('登录状态已改变，请重试')
      staleSession.code = 'SESSION_CHANGED'
      throw staleSession
    }
    var result = res && res.result
    if (!result || !result.ok) {
      var error = new Error((result && result.message) || '云端操作失败，请重试')
      error.code = result && result.code
      throw error
    }
    if (result.account) this.applyAccount(result.account)
    return result
  },

  applyAccount: function (account) {
    var previous = this.globalData.account
    var changed = !previous || previous.pairId !== account.pairId ||
      previous.openId !== account.openId || previous.paired !== account.paired
    this.globalData.account = account
    this.globalData.cloudReady = !!(account.paired && account.pairId)
    if (!this.globalData.cloudReady) this.globalData.db = null
    else if (changed || !this.globalData.db) this.globalData.db = kitchenDb(this.coupleAction.bind(this))
    if (changed) {
      this.globalData.cloudSyncPromise = null
      if (this.globalData.cloudReady) {
        var that = this
        var scope = this._sessionVersion
        this.globalData.cloudSyncPromise = this.syncSharedKitchen().catch(function (err) {
          if (that._sessionVersion !== scope) return
          console.warn('共享厨房初始化失败', err.message)
          that.globalData.needRefresh = true
        })
      }
    }
  },

  canEnterKitchen: function () {
    if (!this.globalData.cloudConfigured || this.globalData.cloudReady) return true
    if (!this._redirecting) {
      this._redirecting = true
      var that = this
      wx.reLaunch({ url: '/pages/home/home', complete: function () { that._redirecting = false } })
    }
    return false
  },

  storageKey: function (key) {
    if (scopedKeys.indexOf(key) === -1 || !this.globalData.cloudConfigured) return key
    var account = this.globalData.account
    if (!account || !account.paired || !account.pairId || !account.openId) return ''
    return 'kitchen:' + account.pairId + ':' + account.openId + ':' + key
  },

  getStorageSync: function (key) {
    var scoped = this.storageKey(key)
    return scoped ? wx.getStorageSync(scoped) : undefined
  },

  setStorageSync: function (key, value) {
    var scoped = this.storageKey(key)
    if (scoped) wx.setStorageSync(scoped, value)
  },

  removeStorageSync: function (key) {
    var scoped = this.storageKey(key)
    if (scoped) wx.removeStorageSync(scoped)
  },

  syncSharedKitchen: async function () {
    var account = this.getAccount()
    var db = this.globalData.db
    if (!db || !account || !account.paired) return
    await this.coupleAction('seedDishes', { dishes: this.buildDefaultDishes() })
    if (this.globalData.db !== db) return
    var data = await Promise.all([this.fetchAllCloudDishes(db), this.fetchAllCloudOrders(db)])
    var current = this.getAccount()
    if (!current || current.openId !== account.openId || current.pairId !== account.pairId) return
    this.saveDishes(data[0])
    this.setStorageSync('orders', data[1])
  },

  refreshOrders: async function () {
    if (!this.globalData.cloudReady) return this.getStorageSync('orders') || []
    await this.globalData.cloudSyncPromise
    var serial = (this._orderSnapshot || 0) + 1
    this._orderSnapshot = serial
    var scope = this.storageKey('orders')
    if (!scope || !this.globalData.db) return []
    var orders = await this.fetchAllCloudOrders(this.globalData.db)
    if (this._orderSnapshot === serial && this.storageKey('orders') === scope) {
      this.setStorageSync('orders', orders)
    }
    return this.getStorageSync('orders') || []
  },

  cacheOrderResult: function (result, orderId, rememberForAssistant = false) {
    this._orderSnapshot = (this._orderSnapshot || 0) + 1
    var order = result.data
    var id = order ? order._id : orderId
    if (!id) return
    var orders = (this.getStorageSync('orders') || []).filter(function (row) { return row._id !== id })
    if (order) orders.push(order)
    this.setStorageSync('orders', orders)
    if (!order && this._lastKitchenOrder && this._lastKitchenOrder.order.id === id) this._lastKitchenOrder = null
    const account = this.getAccount()
    if (rememberForAssistant && order && account && account.paired && order.creatorOpenId === account.openId &&
        typeof order.createTime === 'string' && order.createTime) {
      this._lastKitchenOrder = {
        version: this._sessionVersion, pairId: account.pairId, openId: account.openId, at: Date.now(),
        order: { id, date: order.date, mealType: order.mealType, createTime: order.createTime }
      }
    }
  },

  recentKitchenOrder: function () {
    const recent = this._lastKitchenOrder
    const account = this.getAccount()
    if (recent && account && account.paired && recent.version === this._sessionVersion &&
        recent.pairId === account.pairId && recent.openId === account.openId && Date.now() - recent.at < 10 * 60 * 1000) {
      return recent.order
    }
    return null
  },

  rememberSavedKitchenDish: function (id) {
    const account = this.getAccount()
    if (typeof id !== 'string' || !id || !account || !account.paired) return
    this._lastSavedKitchenDish = {
      value: { kind: 'addedDish', dishIds: [id] },
      version: this._sessionVersion, pairId: account.pairId, openId: account.openId, at: Date.now()
    }
  },

  recentSavedKitchenDish: function () {
    const recent = this._lastSavedKitchenDish
    const account = this.getAccount()
    if (recent && account && account.paired && recent.version === this._sessionVersion &&
        recent.pairId === account.pairId && recent.openId === account.openId) return recent
    return null
  },

  decorateDishes: function (dishes) {
    return (dishes || []).map(function (dish) {
      var fallback = Object.prototype.hasOwnProperty.call(dishPhotos, dish.name) ? dishPhotos[dish.name] : ''
      var isCloud = function (src) { return typeof src === 'string' && src.indexOf('cloud://') === 0 }
      return Object.assign({}, dish, {
        fallbackImage: fallback,
        displayImage: (!isCloud(dish.imageBase64) && dish.imageBase64) || dish.imageUrl ||
          (!isCloud(dish.imageFileId) && dish.imageFileId) || fallback
      })
    })
  },

  dishImageUrls: function (ids) {
    return this.coupleAction('dishImageUrls', { fileIds: ids })
  },

  // 用户同意隐私协议（由页面按钮触发）
  agreePrivacy: function () {
    this.globalData.privacyAgreed = true
    this.globalData.showPrivacyPopup = false
    wx.setStorageSync('privacyAgreed', true)
    // 关闭当前页面的弹窗
    var pages = getCurrentPages()
    if (pages.length > 0) {
      var currentPage = pages[pages.length - 1]
      if (currentPage && currentPage.setData) {
        currentPage.setData({ showPrivacyPopup: false })
      }
    }
    console.log('[一二布布厨房] 用户已同意隐私协议')
  },

  // 用户拒绝隐私协议
  rejectPrivacy: function () {
    this.globalData.showPrivacyPopup = false
    var pages = getCurrentPages()
    if (pages.length > 0) {
      var currentPage = pages[pages.length - 1]
      if (currentPage && currentPage.setData) {
        currentPage.setData({ showPrivacyPopup: false })
      }
    }
  },

  // 保存菜品到 Storage（自动去除 imageBase64 防止超出 10MB 限制）
  saveDishes: function (dishes) {
    var cloudReady = this.globalData.cloudReady
    var stripped = dishes.map(function (d) {
      var copy = Object.assign({}, d)
      delete copy.fallbackImage
      delete copy.displayImage
      if (copy.imageFileId && copy.imageFileId.indexOf('cloud://') === 0) delete copy.imageUrl
      if (cloudReady && copy.imageFileId) copy.imageBase64 = ''
      return copy
    })
    try {
      this.setStorageSync('dishes', stripped)
      return true
    } catch (e) {
      console.warn('[一二布布厨房] 保存菜品到Storage失败:', e.errMsg || e.message)
      return false
    }
  },

  // 确保本地 Storage 有菜品数据（如果没有则初始化默认菜品）
  ensureLocalDishes: function () {
    var existing = this.getStorageSync('dishes')
    if (Array.isArray(existing)) {
      return existing
    }
    var dishes = this.buildDefaultDishes()
    this.saveDishes(dishes)
    console.log('[一二布布厨房] 已初始化默认菜品到本地存储，共 ' + dishes.length + ' 道')
    return dishes
  },

  // 分页拉取云端所有菜品
  fetchAllCloudDishes: function (db) {
    var PAGE_SIZE = 20  // 微信云数据库客户端单次最多20条
    var allDishes = []

    function fetchPage(skip) {
      return db.collection('dishes')
        .orderBy('createTime', 'asc')
        .skip(skip)
        .limit(PAGE_SIZE)
        .get()
        .then(function (res) {
          var data = res.data || []
          allDishes = allDishes.concat(data)
          if (data.length >= PAGE_SIZE) {
            return fetchPage(skip + PAGE_SIZE)
          }
          // 调试：检查云端数据是否包含 name
          var noNameCount = allDishes.filter(function(d) { return !d.name }).length
          if (noNameCount > 0) {
            console.warn('[一二布布厨房] 云端有 ' + noNameCount + ' 道菜品缺少name字段')
          }
          return allDishes
        })
    }

    return fetchPage(0)
  },

  // 分页拉取云端所有订单
  fetchAllCloudOrders: function (db) {
    var PAGE_SIZE = 20
    var allOrders = []

    function fetchPage(skip) {
      return db.collection('orders')
        .orderBy('date', 'asc')
        .skip(skip)
        .limit(PAGE_SIZE)
        .get()
        .then(function (res) {
          var data = res.data || []
          allOrders = allOrders.concat(data)
          if (data.length >= PAGE_SIZE) {
            return fetchPage(skip + PAGE_SIZE)
          }
          return allOrders
        })
    }

    return fetchPage(0)
  },

  // 合并订单数组（云端优先，本地独有的保留）。以 date+mealType+creatorOpenId 为键
  //
  // 【为什么改成云端优先】云端才是两台设备共享的那一份真相，本地只是缓存。
  // 这里原来是「本地优先」，而周报页 loadWeekOrders 是「云端优先」——同一份数据
  // 在两个页面会合出不同结果（例如对方删掉的订单在点单页还活着）。两边统一成
  // 云端优先后，这个问题消失；算法与 weekly.js 保持一致。
  //
  // 【本地删的不会因此复活】三个调用点都在合并之后立刻调用 applyPendingDeletions()
  // 把本地待删的菜品重新摘掉（app.syncOrdersOnLaunch、order.js 两处），
  // 所以云端优先不会让本地删除失效。新增调用方时必须一并调用它。
  mergeOrders: function (localOrders, cloudOrders) {
    var cloudByKey = {}
    for (var ci = 0; ci < cloudOrders.length; ci++) {
      var co = cloudOrders[ci]
      cloudByKey[co.date + '_' + co.mealType + '_' + (co.creatorOpenId || '')] = co
    }
    var merged = []
    var used = {}
    // 先按本地顺序走一遍：同 key 用云端版本，本地独有的保留（还没同步上去的）
    for (var li = 0; li < localOrders.length; li++) {
      var lo = localOrders[li]
      var lkey = lo.date + '_' + lo.mealType + '_' + (lo.creatorOpenId || '')
      if (used[lkey]) continue
      used[lkey] = true
      merged.push(cloudByKey.hasOwnProperty(lkey) ? cloudByKey[lkey] : lo)
    }
    // 再补上云端独有的（对方手机创建的、本机还没有的）
    for (var cj = 0; cj < cloudOrders.length; cj++) {
      var co2 = cloudOrders[cj]
      var ckey = co2.date + '_' + co2.mealType + '_' + (co2.creatorOpenId || '')
      if (used[ckey]) continue
      used[ckey] = true
      merged.push(co2)
    }
    return merged
  },

  // 价格四舍五入到1位小数（最多一位小数）
  toFixed1: function (num) {
    return Math.round((num || 0) * 10) / 10
  },

    // 订单合计：把 dishes 数组的价格求和，统一四舍五入到 1 位小数。
    // 【为什么要有它】这段求和原先散落在 4 个文件共 10 处，而且有的包了 toFixed1、
    // 有的没包 —— 没包的那些遇到非整数价格会算出 12.300000000000001。
    // 全部走这里，将来加打折/服务费也只改一处。
    sumOrderTotal: function (dishes) {
      var sum = (dishes || []).reduce(function (s, d) {
        return s + (Number(d && d.price) || 0)
      }, 0)
      return this.toFixed1(sum)
    },

  // 应用待删列表过滤订单数组，删除菜品级同步到点单页
  applyPendingDeletions: function (orders, pendingDeletions) {
    if (!pendingDeletions || pendingDeletions.length === 0) return orders
    var result = []
    for (var i = 0; i < orders.length; i++) {
      var order = orders[i]
      var dishes = (order.dishes || []).slice()
      var dishChanged = false
      for (var j = dishes.length - 1; j >= 0; j--) {
        var dish = dishes[j]
        for (var pd = 0; pd < pendingDeletions.length; pd++) {
          if (pendingDeletions[pd].date === order.date &&
              pendingDeletions[pd].mealType === order.mealType &&
              pendingDeletions[pd].dishId === dish.dishId) {
            dishes.splice(j, 1)
            dishChanged = true
            break
          }
        }
      }
      if (dishChanged) {
        if (dishes.length > 0) {
          order.dishes = dishes
          order.totalPrice = this.sumOrderTotal(dishes)
          result.push(order)
        }
        // dishes.length === 0 → 整个订单移除，不加入 result
      } else {
        result.push(order)
      }
    }
    return result
  },

  // 合并菜品数组（双向合并，本地和云端取并集）
  mergeDishes: function (localDishes, cloudAllDishes) {
    var cloudMap = {}
    cloudAllDishes.forEach(function (d) { if (d._id) cloudMap[d._id] = d })
    var localMap = {}
    localDishes.forEach(function (d) { if (d._id) localMap[d._id] = d })

    var merged = []
    var seen = {}

    // 1. 处理云端数据
    cloudAllDishes.forEach(function (d) {
      if (d._id && !seen[d._id]) {
        seen[d._id] = true
        var local = localMap[d._id]
        if (local) {
          // 关键修复：如果本地已标记删除，本地删除优先，不再复活云端数据
          if (local.isActive === false) {
            merged.push(Object.assign({}, local))
            return
          }
          // 双向补全图片：云端没有 → 用本地的；本地没有 → 用云端的
          if (!d.imageBase64 && local.imageBase64) {
            d.imageBase64 = local.imageBase64
          }
          if (!d.imageFileId && local.imageFileId) {
            d.imageFileId = local.imageFileId
          }
          // 食材：云端没有就先用本地的（随后会被补传）
          if ((!d.ingredients || d.ingredients.length === 0) && local.ingredients && local.ingredients.length > 0) {
            d.ingredients = local.ingredients
          }
          // 防御：云端缺少 name 时从本地补回
          if (!d.name && local.name) {
            d.name = local.name
            console.log('[一二布布厨房] 从本地补回菜名: ' + local.name)
          }
        }
        // 兜底 name
        if (!d.name) {
          d.name = '未知菜品'
          console.warn('[一二布布厨房] 菜品缺少name(_id=' + d._id + ')，已兜底')
        }
        merged.push(d)
      }
    })

    // 2. 本地独有的菜品 → 全部保留（不再丢弃，后续补传到云端）
    localDishes.forEach(function (d) {
      if (d._id && !seen[d._id]) {
        seen[d._id] = true
        merged.push(d)
        console.log('[一二布布厨房] 保留本地独有菜品（将补传云端）: ' + d.name)
      }
    })

    return merged
  },

  // 构建默认菜品数据
  // 按菜名猜一个菜系（用于老数据自动归类，以及初始化默认菜单）
  guessCuisine: function (name) {
    var n = String(name || '')
    if (/水果|苹果|香蕉|橙|西瓜|葡萄|梨|桃|草莓|蓝莓/.test(n)) return 'fruit'
    if (/酸奶|牛奶|豆浆|果汁|奶茶|咖啡|饮料|汽水/.test(n)) return 'drink'
    if (/包子|饺子|馒头|花卷|米饭|炒饭|咖喱|面条|拉面|粉|粥|饼|馍|馄饨|云吞/.test(n)) return 'staple'
    if (/蛋糕|布丁|冰淇淋|甜点|糖水|双皮奶|蛋挞|慕斯/.test(n)) return 'dessert'
    if (/串|烧烤|烤肠|炸鸡|薯条|小笼|烧麦|煎饼|凉皮/.test(n)) return 'snack'
    return 'home'
  },

  // 由菜名派生稳定的文档 ID：同名同 ID、改名换 ID。
  // 原来用 default_b_0 这种固定序号，两个人的手机一旦菜单不同，
  // 同一个 ID 会指向不同的菜而互相覆盖。
  makeDishId: function (name) {
    var h = 0
    var str = String(name || '')
    for (var i = 0; i < str.length; i++) {
      h = (h * 31 + str.charCodeAt(i)) >>> 0
    }
    return 'dish_' + h.toString(36)
  },

  buildDefaultDishes: function () {
    var defaults = this.globalData.defaultDishes
    var that = this
    var dishes = []
    var now = new Date().toISOString()
    // 支持两种写法：'菜名'（菜系自动猜）或 { name, cuisine }（显式指定）
    // 不再写 category 字段 —— 菜品不分早餐/晚餐，那是旧场景的遗留
    var list = defaults.dishes || []
    list.forEach(function (item) {
      var name = (typeof item === 'string') ? item : item.name
      var cuisine
      if (typeof item === 'string') {
        cuisine = that.guessCuisine(name)
      } else {
        cuisine = item.cuisine || that.guessCuisine(name)
      }
      dishes.push({
        _id: that.makeDishId(name),
        name: name,
        cuisine: cuisine,
        price: 0,
        minutes: typeof item === 'object' ? item.minutes || 0 : 0,
        ingredients: typeof item === 'object' && Array.isArray(item.ingredients) ? item.ingredients.slice() : [],
        imageFileId: '',
        description: '',
        isActive: true,
        createTime: now,
        updateTime: now
      })
    })
    return dishes
  },

  // ==================== 搜索与分类 ====================

  // 同义词词典（同组内互为同义词，搜索时互相命中）
  DISH_SYNONYMS: [
    ['猪脚', '猪蹄', '猪手'],
    ['土豆', '洋芋', '马铃薯'],
    ['西红柿', '番茄'],
    ['包菜', '卷心菜', '莲花白', '圆白菜'],
    ['粉条', '粉丝', '红薯粉'],
    ['玉米', '苞谷', '包谷'],
    ['豆角', '四季豆', '芸豆'],
    ['蒜薹', '蒜苔'],
    ['鸡蛋', '洋鸡蛋'],
    ['花菜', '菜花', '花椰菜'],
    ['西兰花', '西蓝花', '青花菜'],
    ['红薯', '地瓜', '番薯'],
    ['莴笋', '莴苣', '青笋']
  ],

  // 将关键词扩展为同义词集合
  expandKeyword: function (keyword) {
    var kw = (keyword || '').trim().toLowerCase()
    var terms = kw ? [kw] : []
    if (!kw) return terms
    this.DISH_SYNONYMS.forEach(function (group) {
      var hit = group.some(function (w) {
        var lw = w.toLowerCase()
        return kw.indexOf(lw) !== -1 || lw.indexOf(kw) !== -1
      })
      if (hit) {
        group.forEach(function (w) {
          var lw = w.toLowerCase()
          if (terms.indexOf(lw) === -1) terms.push(lw)
        })
      }
    })
    return terms
  },

  // 按关键词（含同义词）过滤菜品；空关键词返回原数组
  searchDishes: function (dishes, keyword) {
    var kw = (keyword || '').trim()
    if (!kw) return dishes
    var terms = this.expandKeyword(kw)
    return (dishes || []).filter(function (d) {
      var name = (d.name || '').toLowerCase()
      var desc = (d.description || '').toLowerCase()
      return terms.some(function (t) {
        return name.indexOf(t) !== -1 || desc.indexOf(t) !== -1
      })
    })
  },

  // 荤关键词
  _meatKeywords: ['肉', '鸡', '鸭', '鹅', '鱼', '虾', '蟹', '排骨', '猪', '牛', '羊', '肚', '肠', '蹄', '鹌鹑'],
  // 素关键词
  _vegKeywords: ['豆腐', '青菜', '白菜', '菠菜', '生菜', '芹菜', '韭菜', '土豆', '洋芋', '茄子', '豆角', '四季豆', '蘑菇', '香菇', '金针菇', '木耳', '菌', '黄瓜', '番茄', '西红柿', '萝卜', '花菜', '西兰花', '豆芽', '冬瓜', '南瓜', '苦瓜', '莴笋', '蒜薹', '蒜苔', '包菜', '卷心菜', '秋葵', '山药', '藕', '玉米', '海带', '粉条'],
  // 炖菜关键词
  _stewKeywords: ['炖', '煲', '汤', '焖', '卤'],

  // 计算菜品所属分组：{key, title, order}

  // 菜系定义（菜单页 / 编辑页 / 管理页共用）
  CUISINES: [
    { key: 'home', name: '家常菜', emoji: '🍲' },
    { key: 'staple', name: '主食', emoji: '🍚' },
    { key: 'fruit', name: '水果', emoji: '🍎' },
    { key: 'drink', name: '饮品', emoji: '🥤' },
    { key: 'dessert', name: '甜品', emoji: '🍰' },
    { key: 'snack', name: '小吃', emoji: '🍢' }
  ],

  // 构建管理页分组：过滤 isActive → 搜索 → 菜系筛选 → 按菜系分组
  // 返回 [{ key, title, dishes }]，剔除空组
  buildManageSections: function (dishes, filterTab, keyword) {
    var that = this
    var list = (dishes || []).filter(function (d) { return d.isActive !== false })
    // 搜索过滤
    list = this.searchDishes(list, keyword)
    // 菜系筛选（老数据按菜名自动归类）
    if (filterTab && filterTab !== 'all') {
      list = list.filter(function (d) { return (d.cuisine || that.guessCuisine(d.name)) === filterTab })
    }
    // 按菜系分组
    var groupMap = {}
    var groupOrder = {}
    this.CUISINES.forEach(function (c, i) { groupOrder[c.key] = i })
    list.forEach(function (d) {
      var key = d.cuisine || that.guessCuisine(d.name)
      var meta = null
      for (var i = 0; i < that.CUISINES.length; i++) {
        if (that.CUISINES[i].key === key) { meta = that.CUISINES[i]; break }
      }
      if (!meta) meta = that.CUISINES[0]
      // 预置展示字段，供 wxml 直接用
      d.cuisineName = meta.name
      d.cuisineEmoji = meta.emoji
      if (!groupMap[meta.key]) {
        groupMap[meta.key] = { key: meta.key, title: meta.emoji + ' ' + meta.name, order: groupOrder[meta.key], dishes: [] }
      }
      groupMap[meta.key].dishes.push(d)
    })
    var sections = []
    Object.keys(groupMap).forEach(function (k) { sections.push(groupMap[k]) })
    sections.sort(function (a, b) { return a.order - b.order })
    return sections
  },

  // 获取用户 openid
  getUserOpenId: function() {
    return (this.getAccount() || {}).openId || ''
  }
})

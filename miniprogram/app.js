// 【本文件说明】
// // 全局逻辑中枢。四件事：①初始化云开发（CLOUD_ENV_ID 在第 5 行，留空=纯本地模式）；
// ②本地优先的数据层：先读 wx.Storage 立刻渲染，再与云端合并（mergeDishes / mergeOrders）；
// ③菜系推断 guessCuisine()；④由菜名派生稳定 ID makeDishId()。
// 【1.4.0 变更】默认菜单不再写 category；guessCuisine 的饮品规则去掉「可乐」、主食规则加上「咖喱」；
// 同步到云端时补上 cuisine 字段。
// 【1.4.1 变更】
// ① 新增 sumOrderTotal()：原来「价格求和」散在 4 个文件共 10 处、其中 5 处漏了四舍五入，
//    现在统一走这里（避免 12.300000000000001 这类浮点误差）；
// ② 补传云端加 10 分钟时间窗口（REUPLOAD_WINDOW_MS）：原来「本地有、云端没有」就补传，
//    导致云端删掉的菜被本地缓存推回来；
// ③ 删掉死代码 getDishGroup / getIsCreator / resetAllOrders。
// ==================== 项目配置 ====================
// 云开发环境 ID：微信开发者工具 → 云开发 → 设置 里查看，形如 kitchen-1a2b3c4d5e6f
// 留空  → 纯本地模式：数据只存这台手机，两台设备不互通（本地开发/预览用这个）
// 填上  → 云端同步模式：两台设备共享菜单与点单记录（正式使用填这个）
// ==================== 项目配置 ====================
// 云开发环境 ID：微信开发者工具 → 云开发 → 设置 里查看，形如 kitchen-1a2b3c4d5e6f
// 留空  → 纯本地模式：数据只存这台手机，两台设备不互通（本地开发/预览用这个）
// 填上  → 云端同步模式：两台设备共享菜单与点单记录（正式使用填这个）
// 【1.4.2 变更】mergeOrders 从「本地优先」改成「云端优先」—— 原来它和 weekly.js 各写一套，
// 同一份订单在点单页和周报页会算出不同结果。本地删除靠 applyPendingDeletions 兜住，不会复活。
const CLOUD_ENV_ID = 'cloud1-d7gotwyzy3996a61e'

// 家庭菜单：改 miniprogram/config/menu.js 就能换菜单，不用动这个文件
const MENU = require('./config/menu.js')


App({
  onLaunch: function () {
    this.globalData = {
      db: null,
      fileManager: null,
      cloudReady: false,
      cloudSynced: false,
      cloudSyncPromise: null,
      openIdPromise: null,  // 存储 openid 获取的 promise
      isCreator: false,
      userOpenId: '',
      needRefresh: false,  // 编辑保存后标记，让其他页面强制拉取云端
      needRefreshOrders: false,  // 点单操作后标记，让其他页面强制拉取云端订单
      defaultDishes: MENU
    }

    // 隐私协议状态（必须在此处初始化：下面的云开发分支可能提前 return，
    // 放在函数末尾会导致每次冷启动都重复弹窗）
    this.globalData.privacyAgreed = wx.getStorageSync('privacyAgreed') || false

    // 确保本地 Storage 有默认菜品数据
    this.ensureLocalDishes()

    // 未配置云环境 ID：使用纯本地模式（本地开发/预览，两台设备数据不互通）
    if (!CLOUD_ENV_ID) {
      console.log('[一二布布厨房] 未配置云环境 ID，使用纯本地模式（数据仅存本机）')
      return
    }

    if (!wx.cloud) {
      console.warn('[一二布布厨房] 当前基础库不支持云开发，将使用本地存储模式')
      return
    }

    try {
      wx.cloud.init({
        env: CLOUD_ENV_ID,
        traceUser: true
      })
      this.globalData.db = wx.cloud.database()
      this.globalData.fileManager = wx.cloud.getTempFileURL
      this.globalData.cloudReady = true
      console.log('[一二布布厨房] 云开发初始化成功')
      
      // 获取用户 openid 并判断是否为创建者
      var that = this
      this.globalData.openIdPromise = wx.cloud.callFunction({
        name: 'getOpenId',
      }).then(function(res) {
        if (res.result && res.result.openId) {
          var currentOpenId = res.result.openId
          var creatorOpenId = wx.getStorageSync('creatorOpenId')
          if (!creatorOpenId) {
            // 首个用户，标记为创建者
            wx.setStorageSync('creatorOpenId', currentOpenId)
            that.globalData.isCreator = true
            console.log('[一二布布厨房] 当前用户是创建者')
          } else if (creatorOpenId === currentOpenId) {
            // 是创建者
            that.globalData.isCreator = true
            console.log('[一二布布厨房] 当前用户是创建者')
          } else {
            // 普通成员
            that.globalData.isCreator = false
            console.log('[一二布布厨房] 当前用户是普通成员')
          }
          that.globalData.userOpenId = currentOpenId
        }
      }).catch(function(err) {
        console.warn('[一二布布厨房] 获取 openid 失败:', err)
      })
      
      // 异步同步云端数据，并提供 Promise 供页面等待
      this.globalData.cloudSyncPromise = new Promise(function (resolve) {
        that._resolveCloudSync = resolve
      })
      this.syncCloudOnLaunch()
    } catch (e) {
      console.warn('[一二布布厨房] 云开发初始化失败，将使用本地存储模式：', e.message)
      this.globalData.cloudReady = false
    }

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
    var stripped = dishes.map(function (d) {
      return Object.assign({}, d, { imageBase64: '' })
    })
    try {
      wx.setStorageSync('dishes', stripped)
      return true
    } catch (e) {
      console.warn('[一二布布厨房] 保存菜品到Storage失败:', e.errMsg || e.message)
      return false
    }
  },

  // 确保本地 Storage 有菜品数据（如果没有则初始化默认菜品）
  ensureLocalDishes: function () {
    var existing = wx.getStorageSync('dishes')
    if (existing && existing.length > 0) {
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

  globalData: {
    db: null,
    fileManager: null,
    cloudReady: false,
    defaultDishes: MENU
  },

  // 启动时同步：拉取云端 → 合并 → 补传本地独有菜品到云端
  syncCloudOnLaunch: function () {
    if (!this.globalData.cloudReady || !this.globalData.db) {
      if (this._resolveCloudSync) this._resolveCloudSync()
      return
    }
    var db = this.globalData.db
    var that = this

    that.fetchAllCloudDishes(db).then(function (cloudDishes) {
      var localDishes = wx.getStorageSync('dishes') || []

      // 云端数据直接使用（原作者遗留的「豌杂面」过滤 hack 已移除）
      var filteredCloud = cloudDishes

      if (filteredCloud.length > 0) {
        // 云端有数据 → 双向合并
        var merged = that.mergeDishes(localDishes, filteredCloud)

        // ========== Layer2：同步本地删除状态到云端 ==========
        // 如果本地有 isActive:false 但云端 isActive:true，云端也标记删除
        var cloudMap = {}
        cloudDishes.forEach(function (d) { if (d._id) cloudMap[d._id] = d })
        var localMap = {}
        localDishes.forEach(function (d) { if (d._id) localMap[d._id] = d })
        var deleteSyncPromises = []
        merged.forEach(function (d) {
          var localD = localMap[d._id]
          var cloudD = cloudMap[d._id]
          if (localD && cloudD && localD.isActive === false && cloudD.isActive !== false) {
            console.log('[一二布布厨房] 同步删除到云端: ' + d.name + '(_id=' + d._id + ')')
            deleteSyncPromises.push(
              db.collection('dishes').doc(d._id).update({
                data: { isActive: false }
              }).catch(function (err) {
                console.warn('[一二布布厨房] 同步删除到云端失败:', d._id, err.errMsg || err.message)
              })
            )
          }
        })
        if (deleteSyncPromises.length > 0) {
          Promise.all(deleteSyncPromises).then(function () {
            console.log('[一二布布厨房] 已同步 ' + deleteSyncPromises.length + ' 条本地删除到云端')
          })
        }

        that.saveDishes(merged)
        console.log('[一二布布厨房] 云端 ' + cloudDishes.length + ' 道（过滤后 ' + filteredCloud.length + ' 道）+ 本地合并后 ' + merged.length + ' 道')

        // 补传本地独有菜品到云端（本地有但云端没有的）
        //
        // 【为什么要限制时间窗口】原来只要「本地有、云端没有」就补传，于是出现这个坑：
        // 在云端删掉一道菜后，另一台设备（或本机）的本地缓存里还有它 -> 被判定为
        // 「本地独有」-> 又推回云端，删了等于没删。今天（2026-09-14）就复现过：
        // 云端清空重建 22 道后，馒头/包子/水果被本地缓存推了回来。
        //
        // 现在只补传「最近新建」的：真·离线新建的菜仍能同步上去，
        // 而存在很久的老数据在云端消失，说明它确实是被删了，不该复活。
        var REUPLOAD_WINDOW_MS = 10 * 60 * 1000   // 10 分钟
        var cloudIdSet = {}
        filteredCloud.forEach(function (d) { if (d._id) cloudIdSet[d._id] = true })
        var nowMs = Date.now()
        var toUpload = merged.filter(function (d) {
          if (!d._id || cloudIdSet[d._id] || d.isActive === false) return false
          var created = Date.parse(d.createTime || '')
          if (isNaN(created)) return false          // 没有时间戳的，保守起见不补传
          return (nowMs - created) < REUPLOAD_WINDOW_MS
        })
        var skipped = merged.filter(function (d) {
          return d._id && !cloudIdSet[d._id] && d.isActive !== false
        }).length - toUpload.length
        if (skipped > 0) {
          console.log('[一二布布厨房] ' + skipped + ' 道本地菜品在云端已不存在且不是新建的，按「已被删除」处理，不补传')
        }
        if (toUpload.length > 0) {
          console.log('[一二布布厨房] 发现 ' + toUpload.length + ' 道本地独有菜品，补传云端')
          var promises = toUpload.map(function (dish) {
            return db.collection('dishes').doc(dish._id).set({
              data: {
                name: dish.name,
                cuisine: dish.cuisine || that.guessCuisine(dish.name),
                price: dish.price || 0,
                imageBase64: dish.imageBase64 || '',
                imageFileId: dish.imageFileId || '',
                description: dish.description || '',
                ingredients: dish.ingredients || [],
                isActive: true,
                createTime: dish.createTime || new Date().toISOString(),
                updateTime: dish.updateTime || dish.createTime || new Date().toISOString()
              }
            }).catch(function (err) {
              console.warn('[一二布布厨房] 补传失败: ' + dish.name, err.errMsg || err.message)
            })
          })
          Promise.all(promises).then(function () {
            console.log('[一二布布厨房] 补传完成')
            that.globalData.cloudSynced = true
            if (that._resolveCloudSync) that._resolveCloudSync()
          })
        } else {
          that.globalData.cloudSynced = true
          if (that._resolveCloudSync) that._resolveCloudSync()
        }
      } else if (cloudDishes.length === 0) {
        // 云端真正无数据 → 上传全部本地菜品
        console.log('[一二布布厨房] 云端无数据，上传本地 ' + localDishes.length + ' 道菜品')
        var promises = []
        localDishes.forEach(function (dish) {
          if (dish.isActive === false) return
          promises.push(db.collection('dishes').doc(dish._id).set({
            data: {
              name: dish.name,
              cuisine: dish.cuisine || that.guessCuisine(dish.name),
              price: dish.price || 0,
              imageBase64: dish.imageBase64 || '',
              imageFileId: dish.imageFileId || '',
              description: dish.description || '',
              ingredients: dish.ingredients || [],
              isActive: true,
              createTime: dish.createTime || new Date().toISOString(),
              updateTime: dish.updateTime || dish.createTime || new Date().toISOString()
            }
          }))
        })
        Promise.all(promises).then(function () {
          return that.fetchAllCloudDishes(db)
        }).then(function (r) {
          if (r && r.length > 0) {
            var currentLocal = wx.getStorageSync('dishes') || []
            var merged = that.mergeDishes(currentLocal, r)
            that.saveDishes(merged)
            console.log('[一二布布厨房] 上传完成，合并后共 ' + merged.length + ' 道菜品')
          }
          that.globalData.cloudSynced = true
          if (that._resolveCloudSync) that._resolveCloudSync()
        }).catch(function (err) {
          console.warn('[一二布布厨房] 上传同步失败:', err.errMsg || err.message)
          that.globalData.cloudSynced = true
          if (that._resolveCloudSync) that._resolveCloudSync()
        })
      } else {
        // 云端数据为空（本地记录的删除已同步到云端）
        console.log('[一二布布厨房] 云端 ' + cloudDishes.length + ' 道均被过滤，无需合并')
        that.globalData.cloudSynced = true
        if (that._resolveCloudSync) that._resolveCloudSync()
      }
    }).catch(function (err) {
      console.warn('[一二布布厨房] 云同步查询失败:', err.errMsg || err.message)
      that.globalData.cloudSynced = true
      if (that._resolveCloudSync) that._resolveCloudSync()
    })
    // ========== 启动时同步订单 ==========
    that.syncOrdersOnLaunch()
  },

  // 启动时同步订单
  syncOrdersOnLaunch: function () {
    if (!this.globalData.cloudReady || !this.globalData.db) {
      return
    }
    var that = this
    var db = this.globalData.db
    that.fetchAllCloudOrders(db).then(function (cloudOrders) {
      if (!cloudOrders || cloudOrders.length === 0) return
      var localOrders = wx.getStorageSync('orders') || []
      var merged = that.mergeOrders(localOrders, cloudOrders)
      // 应用待删列表过滤，避免云端未同步的已删菜品在启动时被恢复
      var pendingDeletions = wx.getStorageSync('pendingDeletions') || []
      if (pendingDeletions.length > 0) {
        merged = that.applyPendingDeletions(merged, pendingDeletions)
      }
      wx.setStorageSync('orders', merged)
      console.log('[一二布布厨房] 启动时同步订单: 云端 ' + cloudOrders.length + ' 条 + 本地 ' + localOrders.length + ' 条 = ' + merged.length + ' 条')
    }).catch(function (err) {
      console.warn('[一二布布厨房] 启动时订单同步失败:', err.errMsg || err.message)
    })
  },


  // 获取用户 openid
  getUserOpenId: function() {
    return this.globalData.userOpenId
  },

  // 获取本地设备唯一标识（同步获取，不依赖云函数）
  getDeviceId: function() {
    var id = wx.getStorageSync('deviceUUID')
    if (!id) {
      id = 'device_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 8)
      wx.setStorageSync('deviceUUID', id)
    }
    return id
  },


  // 发送点单通知（云端记录 + 本地提示）
  sendOrderNotification: function(order) {
    var totalPrice = this.sumOrderTotal(order.dishes)
    var dishNames = (order.dishes || []).map(function(d) { return d.name }).join('、')
    
    console.log('[一二布布厨房] 📢 新点单: ' + (order.creatorName || '成员') + ' | ' + dishNames + ' | ¥' + totalPrice.toFixed(2))
    
    // 将通知写入云端共享文档，供开发者在周报页检测
    if (this.globalData.cloudReady && this.globalData.db) {
      var db = this.globalData.db
      var notiData = {
        type: 'order_confirmed',
        creatorName: order.creatorName || '成员',
        dishNames: dishNames,
        totalPrice: totalPrice,
        confirmedTime: order.confirmedTime,
        date: order.date,
        mealType: order.mealType,
        read: false,
        createTime: new Date().toISOString()
      }
      db.collection('notifications').add({ data: notiData }).then(function() {
        console.log('[一二布布厨房] 通知已写入云端')
      }).catch(function(err) {
        console.warn('[一二布布厨房] 通知写入云端失败:', err.errMsg || err.message)
      })
    }
  }
})

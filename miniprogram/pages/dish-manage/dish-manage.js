// 【本文件说明】
// // 管理页逻辑。分组用的是 app.buildManageSections()（按菜系），
// 不是 app.getDishGroup()（那个按早餐/晚餐分，已废弃、全项目无人调用）。
// 【1.4.2 变更】initData 从「重置成默认菜单」改成「增量恢复」：只补缺失的、复活软删的，
// 不动你自己加过或改过的菜；优先走 manageDishes 云函数（能改对方创建的记录），
// 并保留客户端直写作为退路，失败条数如实报出（不再假报成功）。
const app = getApp()

Page({
  data: {
    dishes: [],
    sections: [],
    loading: true,
    filterTab: 'all',
    searchKeyword: '',
    tabs: [
      { key: 'all', name: '全部' },
      { key: 'home', name: '家常菜' },
      { key: 'staple', name: '主食' },
      { key: 'fruit', name: '水果' },
      { key: 'drink', name: '饮品' },
      { key: 'dessert', name: '甜品' },
      { key: 'snack', name: '小吃' }
    ]
  },

  onLoad() {
    this.loadDishes()
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 })
    }
    // 每次进入管理页重新加载菜品列表（保留旧数据直到新数据就绪）
    this.loadDishes()
  },

  switchFilter(e) {
    this.setData({ filterTab: e.currentTarget.dataset.tab })
    // 切换筛选只需重新过滤本地数据，不需要重新拉云端
    this.loadDishes(true)
  },

  // 搜索输入
  onSearchInput(e) {
    this.setData({ searchKeyword: e.detail.value })
    this.applyFilter(this.allDishes)
  },

  // 清除搜索
  clearSearch() {
    this.setData({ searchKeyword: '' })
    this.applyFilter(this.allDishes)
  },

  // 加载菜品（先展示本地缓存，后台异步拉云端）
  // useLocal=true 时仅从本地 Storage 重新加载（用于切换筛选等场景，不拉云端）
  async loadDishes(useLocal) {
    var needRefresh = app.globalData.needRefresh

    // 1. 立即展示本地缓存（秒开，不等待云端）
    var localDishes = wx.getStorageSync('dishes') || []
    if (localDishes.length > 0) {
      this.allDishes = localDishes
      this.applyFilter(localDishes)
      this.resolveImageUrls()
      this.setData({ loading: false })
    } else {
      this.setData({ loading: true })
    }

    // 仅本地模式（切换筛选等场景），不拉云端
    if (useLocal) return

    // 2. 等待初始同步完成（仅在不需要强制刷新时）
    if (!needRefresh && app.globalData.cloudSyncPromise) {
      try { await app.globalData.cloudSyncPromise } catch (e) {}
    }

    // 3. 拉取云端最新数据
    if (app.globalData.cloudReady && app.globalData.db) {
      try {
        var db = app.globalData.db
        var cloudDishes = await app.fetchAllCloudDishes(db)
        if (cloudDishes && cloudDishes.length > 0) {
          console.log('[一二布布厨房] 从云端刷新管理页 ' + cloudDishes.length + ' 道菜品' + (needRefresh ? '（强制刷新）' : ''))
          // 云端数据直接使用（原作者遗留的「豌杂面」过滤 hack 已移除）
          var filteredCloud = cloudDishes
          if (filteredCloud && filteredCloud.length > 0) {
            var currentLocal = wx.getStorageSync('dishes') || []
            var merged = app.mergeDishes(currentLocal, filteredCloud)
          // 清除已缓存的图片临时URL，强制重新解析（临时URL约2小时过期）
          merged.forEach(function (d) {
            if (d.imageFileId && d.imageFileId.indexOf('cloud://') === 0) {
              d.imageUrl = ''
            }
          })
          app.saveDishes(merged)
          this.allDishes = merged
          this.applyFilter(merged)
          this.resolveImageUrls()
          this.setData({ loading: false })
          // 清除强制刷新标记
          if (needRefresh) {
            app.globalData.needRefresh = false
          }
        } else {
          // 云端只有过滤掉的脏数据，不做合并
          console.log('[一二布布厨房] 云端 ' + cloudDishes.length + ' 道均被过滤')
        }
        }
      } catch (err) {
        console.warn('[一二布布厨房] 云端刷新失败，使用本地数据')
      }
    }
  },

  // 应用筛选条件并设置数据（使用分组排序）
  applyFilter(dishes) {
    var sections = app.buildManageSections(dishes, this.data.filterTab, this.data.searchKeyword)
    this.setData({ sections: sections })
  },

  loadFromLocal() {
    this.allDishes = app.ensureLocalDishes()
    this.applyFilter(this.allDishes)
    this.setData({ loading: false })
    this.resolveImageUrls()
  },

  // 将 cloud:// 图片文件ID转为临时URL（解决非创建者无法查看图片的问题）
  resolveImageUrls() {
    if (!app.globalData.cloudReady) return
    // 防止重入：正在解析时不重复发起请求
    if (this._resolving) return
    // 处理所有菜品（而非仅当前筛选显示的），确保切换筛选后图片也能显示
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
    this._resolving = true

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
        wx.cloud.getTempFileURL({
          fileList: batch,
          success: function (res) {
            if (res.fileList) {
              res.fileList.forEach(function (f) {
                if (f.tempFileURL && f.status === 0) allUrlMap[f.fileID] = f.tempFileURL
              })
            }
            resolve()
          },
          fail: function (err) {
            console.warn('[一二布布厨房] getTempFileURL批次失败:', err.errMsg || err.message)
            resolve()
          }
        })
      })
    })

    Promise.all(batchPromises).then(function () {
      // 1. 更新 allDishes（确保切换筛选后图片也能显示）
      var allDishes = that.allDishes || []
      allDishes.forEach(function (d) {
        if (d.imageFileId && allUrlMap[d.imageFileId]) {
          d.imageUrl = allUrlMap[d.imageFileId]
        }
      })
      // 2. 重新筛选以更新当前显示
      that.applyFilter(allDishes)
      // 3. 缓存 imageUrl 到 Storage
      app.saveDishes(allDishes)
      that._resolving = false
      console.log('[一二布布厨房] 已解析并缓存 ' + Object.keys(allUrlMap).length + ' 个图片URL')
    })
  },

  getDefaultDishes() {
    return app.buildDefaultDishes()
  },

  // 跳转新增
  addDish() {
    wx.navigateTo({ url: '/pages/dish-edit/dish-edit' })
  },

  // 跳转编辑
  editDish(e) {
    var id = e.currentTarget.dataset.id
    wx.navigateTo({ url: '/pages/dish-edit/dish-edit?id=' + id })
  },

  // 删除菜品
  deleteDish(e) {
    var that = this
    var id = e.currentTarget.dataset.id
    var name = e.currentTarget.dataset.name

    wx.showModal({
      title: '确认删除',
      content: '确定要删除「' + name + '」吗？',
      success: async function(res) {
        if (res.confirm) {
          try {
            // 云数据库软删除
            if (app.globalData.cloudReady && app.globalData.db) {
              try {
                await app.globalData.db.collection('dishes').doc(id).update({
                  data: { isActive: false }
                })
              } catch (e) {
                console.warn('[一二布布厨房] 云数据库删除失败，仅删除本地')
              }
            }
            // 本地同步：标记为删除而非物理删除
            var localDishes = wx.getStorageSync('dishes') || []
            for (var i = 0; i < localDishes.length; i++) {
              if (localDishes[i]._id === id) {
                localDishes[i].isActive = false
                break
              }
            }
            app.saveDishes(localDishes)

            // 标记需要重新同步，让其他页面感知删除操作
            app.globalData.needRefresh = true
            wx.showToast({ title: '已删除', icon: 'success' })
            that.loadDishes()
          } catch (err) {
            console.error('删除失败:', err)
            wx.showToast({ title: '删除失败', icon: 'none' })
          }
        }
      }
    })
  },

  // 恢复默认菜品（增量语义）
  //
  // 语义是「把默认菜单里缺的加回来」，**不是**「重置成默认菜单」——
  // 不会清空、也不会覆盖你们自己加过或改过的菜。
  //
  // 【原来点了为什么没用】三个问题叠加：
  //   1. app.saveDishes(defaults) 是整表替换（见 app.js saveDishes：直接
  //      setStorageSync 覆盖），会连带抹掉用户自己加的菜；
  //   2. 云端对每道菜调 db.add()，而这些文档的 _id 是菜名派生的稳定 ID
  //      （app.makeDishId），云端若已存在同 _id 的软删记录，add 必然失败，
  //      失败又被 catch 吞成一行 console.warn；
  //   3. 无条件弹「初始化成功」，随后 loadDishes() 走 mergeDishes，
  //      云端版本（isActive:false）优先并把这个状态写回本地 → 菜又消失。
  // 现在：本地只做「补齐 + 复活」；云端走 manageDishes 云函数（管理员权限）
  // 按 _id 做幂等恢复；结果如实反馈，不再假报成功。
  async initData() {
    wx.showLoading({ title: '恢复中...' })

    // 1) 本地：补齐缺失的默认菜 + 复活被软删的默认菜，其它菜一律不动
    var defaults = app.buildDefaultDishes()
    var localDishes = wx.getStorageSync('dishes') || []
    var localMap = {}
    localDishes.forEach(function (d) { if (d._id) localMap[d._id] = d })

    var restoredLocal = 0
    defaults.forEach(function (def) {
      var cur = localMap[def._id]
      if (!cur) {
        localDishes.push(def)
        localMap[def._id] = def
        restoredLocal++
      } else if (cur.isActive === false) {
        // 已存在但被软删 → 只把开关打开，保留用户改过的名字/价格/图片等字段
        cur.isActive = true
        cur.updateTime = new Date().toISOString()
        restoredLocal++
      }
    })
    app.saveDishes(localDishes)

    // 2) 云端恢复
    //    优先走 manageDishes 云函数（管理员权限，能改对方创建的记录）。
    //    云函数没部署时退回客户端直写：能新建缺失的、能复活自己创建的，
    //    但对方创建的记录会被「仅创建者可写」拒绝 —— 失败条数会如实报出来，
    //    不会像原来那样假装成功。
    var cloudRes = { ok: false, reason: 'cloud-unavailable' }
    if (app.globalData.cloudReady && app.globalData.db) {
      try {
        var res = await wx.cloud.callFunction({
          name: 'manageDishes',
          data: { action: 'restoreDishes', dishes: defaults }
        })
        if (res && res.result) {
          cloudRes = res.result
        } else {
          throw new Error('云函数返回为空')
        }
      } catch (e) {
        console.warn('[一二布布厨房] manageDishes 不可用，退回客户端直写:', (e && e.errMsg) || String(e))
        cloudRes = await this._restoreDishesDirect(defaults)
      }
    }

    wx.hideLoading()

    // 3) 如实反馈 —— 没写成就不报成功
    var changed = (cloudRes.created || 0) + (cloudRes.restored || 0)
    if (cloudRes.ok) {
      this.loadDishes()   // 云端已一致，重新拉取确认
      wx.showToast({
        title: changed > 0 ? ('已恢复 ' + changed + ' 道') : '默认菜品已齐全',
        icon: 'success'
      })
    } else {
      var why = cloudRes.reason === 'cloud-unavailable'
        ? '云端未连接'
        : (cloudRes.msg || cloudRes.error || '云端写入失败')
      wx.showModal({
        title: changed > 0 ? '部分恢复' : '云端恢复失败',
        content: '本地已恢复 ' + restoredLocal + ' 道；云端成功 ' + changed +
          ' 道，失败 ' + (cloudRes.failed || 0) + ' 道。' + why +
          '\n\n要让云端也恢复，二选一：' +
          '\n① 部署 manageDishes 云函数（开发者工具里右键该目录 → 上传并部署：云端安装依赖）' +
          '\n② 把 dishes 集合权限改成「所有用户可读写」' +
          '\n\n在云端写成功之前，这次恢复只在本机有效，下次同步会被云端的删除状态覆盖。',
        showCancel: false
      })
    }
  },

  // 客户端直写的恢复（云函数不可用时的退路）
  // 能新建缺失的默认菜、能复活自己创建的软删菜；
  // 对方创建的文档会被「仅创建者可写」拒绝，失败会计入 failed / denied。
  async _restoreDishesDirect(defaults) {
    var db = app.globalData.db
    var created = 0, restored = 0, unchanged = 0, failed = 0, denied = 0
    var errors = []
    for (var i = 0; i < defaults.length; i++) {
      var def = defaults[i]
      var cur = null
      try {
        var g = await db.collection('dishes').doc(def._id).get()
        cur = g && g.data
      } catch (e) {
        cur = null   // 不存在（或读不到）→ 按「需要新建」处理
      }
      try {
        if (cur) {
          if (cur.isActive === false) {
            await db.collection('dishes').doc(def._id).update({
              data: { isActive: true, updateTime: new Date().toISOString() }
            })
            restored++
          } else {
            unchanged++   // 已经启用的不动，避免覆盖用户改过的字段
          }
        } else {
          await db.collection('dishes').doc(def._id).set({
            data: {
              name: def.name,
              cuisine: def.cuisine || '',
              price: def.price || 0,
              imageBase64: '',
              imageFileId: '',
              description: '',
              ingredients: [],
              isActive: true,
              createTime: def.createTime || new Date().toISOString(),
              updateTime: new Date().toISOString()
            }
          })
          created++
        }
      } catch (e2) {
        failed++
        var msg = (e2 && (e2.errMsg || e2.message)) || String(e2)
        if (/permission|denied|权限/i.test(msg)) denied++
        if (errors.length < 3) errors.push(def.name + ': ' + msg)
      }
    }
    return {
      ok: failed === 0,
      created: created, restored: restored, unchanged: unchanged,
      failed: failed, denied: denied, total: defaults.length,
      msg: failed
        ? ('失败 ' + failed + ' 道' +
           (denied ? '（其中 ' + denied + ' 道是对方创建的，受「仅创建者可写」限制）' : '') +
           '：' + errors.join('；'))
        : '',
      viaClient: true
    }
  }
})

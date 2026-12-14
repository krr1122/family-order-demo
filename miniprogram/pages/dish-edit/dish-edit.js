// 【本文件说明】
// // 菜品编辑逻辑：读写本地与云端、图片上传（云存储）。
// 注意 category 字段仍在读写（历史遗留），但已不参与任何界面显示。
const app = getApp()

Page({
  data: {
    isEdit: false,
    assistantDraft: false,
    dishId: '',
    name: '',
    cuisine: 'home',
    cuisineOptions: [
      { key: 'home', name: '家常菜' },
      { key: 'fruit', name: '水果' },
      { key: 'drink', name: '饮品' },
      { key: 'staple', name: '主食' },
      { key: 'dessert', name: '甜品' },
      { key: 'snack', name: '小吃' }
    ],
    price: '', minutes: '',
    description: '',
    ingredientsText: '',
    imageFileId: '',
    displayImage: '',
    imageBase64: '',
    imageLocalPath: '',
    saving: false,
    uploading: false
  },

  onLoad(options) {
    if (!app.canEnterKitchen()) return
    options = options || {}
    // 隐私协议：首次进入时弹出原生对话框
    if (!app.globalData.privacyAgreed) {
      this.showPrivacyModal()
    }
    if (options.id) {
      this.setData({ isEdit: true, dishId: decodeURIComponent(options.id) })
      wx.setNavigationBarTitle({ title: '编辑菜品' })
      this.loadDish(decodeURIComponent(options.id))
    } else {
      wx.setNavigationBarTitle({ title: '新增菜品' })
      if (options.source === 'assistant') this.loadAssistantDishDraft()
    }
  },

  loadAssistantDishDraft() {
    const handoff = app.globalData.assistantDishDraft
    app.globalData.assistantDishDraft = null
    if (!handoff || !this.assistantDraftCurrent(handoff)) {
      this.setData({ loadFailed: true })
      wx.showToast({ title: '菜品草稿已失效，请回助手重新生成', icon: 'none' })
      return
    }
    const { dish } = handoff
    this._assistantDraft = handoff
    this.setData({
      assistantDraft: true,
      name: dish.name,
      cuisine: dish.cuisine,
      ingredientsText: dish.ingredients.map(x=>app.food?app.food.line(x):x).join('\n'),
      description: dish.description
    })
  },

  assistantDraftCurrent(handoff) {
    const account = app.getAccount()
    return account && account.paired && account.pairId === handoff.pairId &&
      account.openId === handoff.openId && app._sessionVersion === handoff.version
  },

  async loadDish(id) {
    var d = null
    try {
      if (app.globalData.cloudReady) {
        var res = await app.globalData.db.collection('dishes').doc(id).get()
        d = res.data
      } else {
        d = (app.getStorageSync('dishes') || []).find(function (row) { return row._id === id })
      }
      if (!d || d.isActive === false) throw new Error('菜品未找到')
      var view = app.decorateDishes([d])[0]
      this.setData({
        name: d.name || '', cuisine: d.cuisine || app.guessCuisine(d.name),
        price: d.price ? String(d.price) : '', description: d.description || '',
        minutes: d.minutes ? String(d.minutes) : '',
        ingredientsText: (d.ingredients || []).map(x=>app.food?app.food.line(x):x).join('\n'),
        imageBase64: d.imageBase64 || '', imageFileId: d.imageFileId || '',
        displayImage: view.displayImage
      })
      if (app.globalData.cloudReady && d.imageFileId) {
        try {
          var images = await app.dishImageUrls([d.imageFileId])
          var image = (images.fileList || [])[0]
          if (image && image.tempFileURL && !this.data.imageLocalPath) this.setData({ displayImage: image.tempFileURL })
        } catch (e) {}
      }
    } catch (err) {
      wx.showToast({ title: '无法加载菜品，请返回重试', icon: 'none' })
      this.setData({ loadFailed: true })
    }
  },

  onNameInput(e) {
    this.setData({ name: e.detail.value })
  },

  onMinutesInput(e) { this.setData({ minutes: e.detail.value }) },
  fillRecipeDefaults(){
    const defaults=app.globalData.defaultDishes
    const recipe=defaults && defaults.dishes.find(d=>d.name===this.data.name.trim())
    if(!recipe)return wx.showToast({title:'没有同名参考菜，请手动填写',icon:'none'})
    const patch={}
    if(!this.data.ingredientsText.trim())patch.ingredientsText=recipe.ingredients.join('\n')
    if(!this.data.minutes)patch.minutes=String(recipe.minutes)
    this.setData(patch)
    wx.showToast({title:Object.keys(patch).length?'请核对后再保存':'仅补充空白字段',icon:'none'})
  },
  onPriceInput(e) {
    this.setData({ price: e.detail.value })
  },

  onDescInput(e) {
    this.setData({ description: e.detail.value })
  },



  // 选择图片
  chooseImage() {
    var that = this
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: function(res) {
        if (!res.tempFiles || res.tempFiles.length === 0) {
          wx.showToast({ title: '未选择图片', icon: 'none' })
          return
        }
        // 兼容不同版本的返回字段
        var tempFilePath = res.tempFiles[0].tempFilePath || res.tempFiles[0].file
        if (!tempFilePath) {
          wx.showToast({ title: '图片路径获取失败', icon: 'none' })
          return
        }
        that.setData({ imageLocalPath: tempFilePath, imageFileId: '', imageBase64: '', compressedPath: '' })
        // 立即压缩并转base64
        that.compressAndEncode(tempFilePath)
      },
      fail: function(err) {
        console.warn('[一二布布厨房] 选择图片失败:', err.errMsg || err.message)
        // 区分用户取消和权限/隐私问题
        if (err.errMsg && err.errMsg.indexOf('cancel') !== -1) {
          // 用户主动取消，不提示
          return
        }
        wx.showToast({ title: '无法选择图片，请检查权限设置', icon: 'none', duration: 2000 })
      }
    })
  },

  // 压缩图片并转为 base64（存入数据库，无需云存储）
  compressAndEncode(filePath) {
    var that = this
    that.setData({ uploading: true })
    wx.getImageInfo({
      src: filePath,
      success: function(info) {
        // 计算压缩尺寸（最大宽400px）
        var maxW = 400, w = info.width, h = info.height
        if (w > maxW) { h = Math.round(h * maxW / w); w = maxW }
        // 用 canvas 压缩
        var ctx = wx.createCanvasContext('_compressCanvas', that)
        ctx.drawImage(filePath, 0, 0, w, h)
        ctx.draw(false, function() {
          setTimeout(function() {
            wx.canvasToTempFilePath({
              canvasId: '_compressCanvas',
              fileType: 'jpg',
              quality: 0.6,
              destWidth: w,
              destHeight: h,
              success: function(r) {
                // 读取压缩后的文件为 base64
                var fs = wx.getFileSystemManager()
                fs.readFile({
                  filePath: r.tempFilePath,
                  encoding: 'base64',
                  success: function(fRes) {
                    var base64 = 'data:image/jpeg;base64,' + fRes.data
                    if (that.data.imageLocalPath !== filePath) return
                    that.setData({ imageBase64: base64, compressedPath: r.tempFilePath, uploading: false })
                    console.log('[一二布布厨房] 图片压缩完成，大小约 ' + Math.round(base64.length / 1024) + 'KB')
                  },
                  fail: function() {
                    // 压缩失败，直接读原图
                    fs.readFile({
                      filePath: filePath,
                      encoding: 'base64',
                      success: function(f2) {
                        that.setData({ imageBase64: 'data:image/jpeg;base64,' + f2.data, uploading: false })
                      },
                      fail: function() { that.setData({ uploading: false }) }
                    })
                  }
                })
              },
              fail: function() { that.setData({ uploading: false }) }
            }, that)
          }, 200)
        })
      },
      fail: function() {
        // 获取图片信息失败，直接读原文件
        var fs = wx.getFileSystemManager()
        fs.readFile({
          filePath: filePath,
          encoding: 'base64',
          success: function(fRes) {
            that.setData({ imageBase64: 'data:image/jpeg;base64,' + fRes.data, uploading: false })
          },
          fail: function() { that.setData({ uploading: false }) }
        })
      }
    })
  },

  // 把多行文本解析成食材数组（一行一个）
  parseIngredients() {
    var text = this.data.ingredientsText || ''
    return text.split('\n').map(function (s) { return s.trim() }).filter(function (s) { return s.length > 0 })
  },

  onCuisineChange(e) {
    var idx = e.currentTarget.dataset.index
    var opt = this.data.cuisineOptions[idx]
    if (opt) this.setData({ cuisine: opt.key })
  },

  onIngredientsInput(e) {
    this.setData({ ingredientsText: e.detail.value })
  },

  // 保存菜品
  async saveDish() {
    if (this.data.saving || this.data.uploading || this.data.loadFailed || !app.canEnterKitchen()) return
    const session = app._sessionVersion
    if (this._assistantDraft && !this.assistantDraftCurrent(this._assistantDraft)) {
      this.setData({ loadFailed: true })
      wx.showToast({ title: '登录状态已变化，请回助手重新生成', icon: 'none' })
      return
    }
    var name = this.data.name
    if (!name || !name.trim()) {
      wx.showToast({ title: '请输入菜名', icon: 'none' })
      return
    }

    const duration=String(this.data.minutes||'').trim()
    if(duration && (!/^[1-9]\d{0,3}$/.test(duration)||Number(duration)>1440)){
      wx.showToast({title:'用时请填 1 至 1440 的整数',icon:'none'})
      return
    }
    this.setData({ saving: true })

    // 1. 如果有新选择的本地图片，先上传到云存储获取 fileID
    var imageFileIdForCheck = ''
    if (this.data.imageLocalPath) {
      wx.showLoading({ title: '上传图片...' })
      imageFileIdForCheck = await this.uploadImageToCloud(this.data.compressedPath || this.data.imageLocalPath)
      wx.hideLoading()
      // 纯本地模式（未配置云环境 ID）没有云存储，图片传不上去，
      // 但不该因此阻断整个保存 —— 只有在云端模式下上传失败才提示重试
      if (!imageFileIdForCheck && app.globalData.cloudReady) {
        wx.showToast({ title: '图片上传失败，请重试', icon: 'none' })
        this.setData({ saving: false })
        return
      }
    } else if (this.data.imageFileId && this.data.imageFileId.indexOf('cloud://') === 0) {
      // 编辑模式，没有新图片，使用已有的云存储 fileID
      imageFileIdForCheck = this.data.imageFileId
    }

    // 2. 内容安全检测（文本 + 图片），使用云存储 fileID 检测图片
    var securityPassed = await this.checkContentSecurity(imageFileIdForCheck)
    if (!securityPassed || (this._assistantDraft && !this.assistantDraftCurrent(this._assistantDraft))) {
      this.setData({ saving: false })
      return
    }

    // 3. 图片数据：使用压缩后的 base64
    var imageBase64 = app.globalData.cloudReady ? '' : (this.data.imageBase64 || '')
    if (!app.globalData.cloudReady && this.data.imageLocalPath && !imageBase64) {
      wx.showToast({ title: '图片读取失败，请重新选择', icon: 'none' })
      this.setData({ saving: false })
      return
    }

    var dishData = {
      name: name.trim(),
      price: parseFloat(this.data.price) || 0, minutes: Number(duration),
      description: this.data.description || '',
      imageBase64: imageBase64,
      imageFileId: imageFileIdForCheck,
      ingredients: this.parseIngredients(),
      cuisine: this.data.cuisine || 'home',
      isActive: true
    }

    try {
      if (this.data.isEdit) {
        await this.updateDish(dishData, imageFileIdForCheck)
      } else {
        await this.addDish(dishData, imageFileIdForCheck)
        if (app._sessionVersion === session && app.globalData.cloudReady && typeof app.rememberSavedKitchenDish === 'function') {
          app.rememberSavedKitchenDish(dishData._id)
        }
      }
      // 标记需要重新同步，让其他页面强制拉取云端最新数据
      app.globalData.needRefresh = true
      const handoff = this._assistantDraft
      if (handoff && this.assistantDraftCurrent(handoff) && typeof handoff.onSaved === 'function') {
        handoff.onSaved(dishData._id)
      }
      wx.showToast({ title: '保存成功', icon: 'success' })
      var that = this
      setTimeout(function() {
        that.setData({ saving: false })
        wx.navigateBack({ fail: function(err) { console.warn('[一二布布厨房] 返回失败:', err) } })
      }, 1000)
      return
    } catch (err) {
      console.error('[一二布布厨房] 保存失败:', err)
      wx.showToast({ title: '保存失败: ' + (err.errMsg || err.message || ''), icon: 'none' })
    }
    this.setData({ saving: false })
  },

  // 内容安全检测（文本 + 图片）
  // imgFileId: 云存储文件ID，用于图片内容安全检测
  async checkContentSecurity(imgFileId) {
    if (!app.globalData.cloudReady) {
      // 云开发不可用时跳过检测，允许保存
      return true
    }

    var text = (this.data.name || '') + ' ' + (this.data.description || '')

    try {
      var res = await wx.cloud.callFunction({
        name: 'securityCheck',
        data: { text: text, imgFileId: imgFileId || '' }
      })

      var result = res.result || {}

      if (result.textResult === 'risky') {
        wx.showToast({ title: '内容含违规信息，请修改后重试', icon: 'none', duration: 2000 })
        return false
      }

      if (result.imgResult === 'risky') {
        wx.showToast({ title: '图片含违规信息，请更换后重试', icon: 'none', duration: 2000 })
        return false
      }

      // imgResult === 'checking' 表示异步检测中，允许先保存
      // imgResult === 'pass' 表示通过
      return true
    } catch (err) {
      // 安全检测接口异常时，不阻断用户操作，记录日志
      console.warn('[一二布布厨房] 内容安全检测异常:', err.errMsg || err.message)
      return true
    }
  },

  // 上传图片到云存储（如果有新选择的本地图片）
  async uploadImageToCloud(tempFilePath) {
    if (!tempFilePath || !app.globalData.cloudReady) return ''
    try {
      var cloudPath = 'bubu-dishes/' + app.getAccount().pairId + '/' + Date.now() + '_' + Math.random().toString(36).slice(2, 6) + '.jpg'
      var res = await wx.cloud.uploadFile({
        cloudPath: cloudPath,
        filePath: tempFilePath
      })
      console.log('[一二布布厨房] 图片上传云存储成功: ' + res.fileID)
      return res.fileID
    } catch (err) {
      console.warn('[一二布布厨房] 图片上传云存储失败:', err.errMsg || err.message)
      return ''
    }
  },

  // 新增菜品（imageFileId 已在 saveDish 中上传好）
  async addDish(dishData, imageFileId) {
    var now = new Date().toISOString()
    dishData.createTime = now
    dishData.updateTime = now
    // 先生成本地ID
    dishData._id = this._assistantDishId || 'dish_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)
    if (this._assistantDraft) this._assistantDishId = dishData._id

    // 云数据库写入
    if (app.globalData.cloudReady && app.globalData.db) {
      try {
        var cloudData = {
          name: dishData.name,
          price: dishData.price, minutes: dishData.minutes || 0,
          description: dishData.description,
          ingredients: dishData.ingredients || [],
          cuisine: dishData.cuisine || 'home',
          imageBase64: dishData.imageBase64 || '',
          imageFileId: imageFileId || '',
          isActive: true,
          createTime: now,
          updateTime: now
        }
        await app.globalData.db.collection('dishes').doc(dishData._id).set({ data: cloudData })
        console.log('[一二布布厨房] 云端新增成功: ' + dishData.name)
      } catch (err) {
        throw err
      }
    }

    // 始终同步本地 Storage
    dishData.imageFileId = imageFileId || ''
    var localDishes = (app.getStorageSync('dishes') || []).filter(function (row) { return row._id !== dishData._id })
    localDishes.push(dishData)
    if (!app.saveDishes(localDishes) && !app.globalData.cloudReady) throw new Error('本机存储不足')
  },

  // 更新菜品（imageFileId 已在 saveDish 中上传好）
  async updateDish(dishData, imageFileId) {
    var id = this.data.dishId
    var now = new Date().toISOString()

    // 读取本地原始 createTime（保留不变）
    var localDishes = app.getStorageSync('dishes') || []
    var originalCreateTime = now
    for (var i = 0; i < localDishes.length; i++) {
      if (localDishes[i]._id === id) {
        originalCreateTime = localDishes[i].createTime || now
        break
      }
    }

    // 云数据库：用 set 覆盖写入
    if (app.globalData.cloudReady && app.globalData.db) {
      try {
        var cloudData = {
          name: dishData.name,
          price: dishData.price, minutes: dishData.minutes || 0,
          description: dishData.description,
          ingredients: dishData.ingredients || [],
          cuisine: dishData.cuisine || 'home',
          imageBase64: dishData.imageBase64 || '',
          imageFileId: imageFileId || '',
          isActive: true,
          createTime: originalCreateTime,
          updateTime: now
        }
        delete cloudData.isActive
        delete cloudData.createTime
        await app.globalData.db.collection('dishes').doc(id).update({ data: cloudData })
        console.log('[一二布布厨房] 云端保存成功: ' + dishData.name)
      } catch (err) {
        throw err
      }
    }

    // 同步本地 Storage（保留原始 createTime，更新 updateTime）
    var found = false
    for (var i = 0; i < localDishes.length; i++) {
      if (localDishes[i]._id === id) {
        localDishes[i].name = dishData.name
        localDishes[i].price = dishData.price
        localDishes[i].minutes = dishData.minutes || 0
        localDishes[i].description = dishData.description
        localDishes[i].ingredients = dishData.ingredients || []
        localDishes[i].cuisine = dishData.cuisine || 'home'
        localDishes[i].imageBase64 = dishData.imageBase64
        localDishes[i].imageFileId = imageFileId || localDishes[i].imageFileId
        localDishes[i].updateTime = now
        found = true
        break
      }
    }

    if (!found) {
      dishData._id = id
      dishData.createTime = now
      dishData.updateTime = now
      dishData.imageFileId = imageFileId || ''
      localDishes.push(dishData)
    }

    if (!app.saveDishes(localDishes) && !app.globalData.cloudReady) throw new Error('本机存储不足')
  },

  // 隐私协议：使用微信原生弹窗（系统级，永远在最顶层，不会被遮挡）
  showPrivacyModal() {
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

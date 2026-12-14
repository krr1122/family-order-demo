const tableUi = require('./table')(require('./table-engine'),require('../../config/dish-photos'),require('./fridge'))
const sharedMenuUi = require('./shared-menu')
const ingredientsUi = require('./ingredients')
const cookNotesUi = require('./cook-notes')
const kitchenOverviewUi = require('./kitchen-overview')
const kitchenWebUi = require('./kitchen-web')
const { displayReply } = require('./chat-reply')
const weekUi = require("./week")(displayProposal)
const mediaUi = require('./media')
const featureData = { ...mediaUi.data, ...weekUi.data, ...tableUi.data, ...sharedMenuUi.data, ...ingredientsUi.data, ...cookNotesUi.data, ...kitchenOverviewUi.data, ...kitchenWebUi.data }
const app = getApp()
const MODEL_PROVIDER = 'deepseek-flash'
const SMART_MODE_KEY = 'assistantSmartMode'
const MAX_MESSAGE = 300
const MAX_RENDERED = 40
const MENU_CONTEXT_TTL = 15 * 60 * 1000
const SMART_PANELS = {
  today: { label: '今日厨房', open: 'openKitchenToday', target: '#assistant-overview', visible: 'overviewMode' },
  ranking: { label: '菜品排行', open: 'openKitchenRanking', target: '#assistant-overview', visible: 'overviewMode' },
  shared_menu: { label: '双人菜单', open: 'openSharedMenu', target: '#assistant-shared-menu', visible: 'sharedMenuOpen' },
  saved_meals: { label: '收藏的搭配', open: 'openSavedMeals', target: '#assistant-saved-meals', visible: 'savedMealsOpen' },
  ingredients: { label: '食材与采购', open: 'openIngredients', visible: 'ingredientsOpen', toolsOpen: true },
  cook_notes: { label: '做菜备注', open: 'openCookNotes', target: '#assistant-cook-notes', visible: 'cookNotesOpen', toolsOpen: true },
  shopping: { label: '采购清单', open: 'goTodayShopping' }
}
const MEAL = { breakfast: '午餐', dinner: '晚餐' }

function dataset(event) { return event && event.currentTarget ? event.currentTarget.dataset : {} }
function cleanText(value) { return typeof value === 'string' ? value.trim() : '' }
function accountScope(account) {
  return account && account.paired ? [account.pairId, account.memberId, account.openId].join('|') : ''
}
function displayProposal(raw, index) {
  if (!raw || !['add', 'cancel'].includes(raw.kind) || !raw.token ||
      !MEAL[raw.mealType] || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date || '')) return null
  const dishes = Array.isArray(raw.dishes) ? raw.dishes.filter(dish => dish && typeof dish.name === 'string') : []
  return {
    kind: raw.kind, date: raw.date, mealLabel: MEAL[raw.mealType],
    token: raw.token, dishes, dishSummary: dishes.map(dish => dish.name).join('、'),
    choiceId: raw.orderId || ('choice-' + index),
    statusLabel: raw.confirmed === true ? '已确认' : raw.confirmed === false ? '草稿' : ''
  }
}

Page({
  ...mediaUi.methods,
  ...tableUi.methods,
  ...weekUi.methods,
  ...sharedMenuUi.methods,
  ...ingredientsUi.methods,
  ...cookNotesUi.methods,
  ...kitchenOverviewUi.methods,
  ...kitchenWebUi.methods,
  data: {
    ...featureData,
    navTop: 20, navHeight: 44, navSide: 96,
    paired: false, toolsOpen: false, modelAvailable: false, modelConsent: false, kitchenAvailable: false, modelInfo: 'checking', busy: '', error: '',
    draft: '', mealType: 'breakfast', messages: [], examplesOpen: false, proposal: null, smartPanelLabel: '',
    cancelChoices: [], showCancelPicker: false, selectedCancelId: '',
    examples: ['今晚一二想吃酸甜，布布想吃肉，家里有番茄、鸡蛋、青椒，40分钟','今天谁做饭？', '吐槽一下今晚菜单', '这周喜欢和不喜欢什么？', '记住我不喜欢香菜', '介绍一下可乐鸡翅', '可乐鸡翅怎么做？', '我今天有点累，联网推荐省事的菜', '往菜单里加一道可乐鸡翅', '午餐和昨天一样', '取消我点的单']
  },

  onLoad(options={}) {
    this.setData({fridgeOnly:options.from==='fridge'})
    this._entry=options.from?{from:options.from,meal:options.meal==='breakfast'?'breakfast':'dinner',session:app._sessionVersion}:null
    const { windowWidth, statusBarHeight = 20, safeArea } = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    const top = Math.max(statusBarHeight, safeArea ? safeArea.top : 0)
    const capsule = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect()
    if (!capsule || !capsule.height || !capsule.left || !windowWidth) return this.setData({ navTop: top })
    const gap = Math.max(0, capsule.top - top)
    this.setData({
      navTop: top,
      navHeight: Math.max(44, capsule.height + gap * 2),
      navSide: Math.max(46, windowWidth - capsule.left + 8)
    })
  },
  backFromAssistant() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) })
  },

  onShow() {
    this._visible = true
    const account = app.getAccount()
    const paired = !!(account && account.paired)
    const scope = accountScope(account)
    if (scope !== this._scope) {
      if(this._media)this.cancelMedia()
      this._week = null
      this._scope = scope
      this._messageId = 0
      this._smartTurns = []
      this._kitchenContext = null
      this._lastLookupAt = 0
      this._mealContext = null
      this._smartPanel = null
      this._pendingOrderPreview = false
      this._cancelContext = null
      this._preferSmart = !app.getStorageSync || app.getStorageSync(SMART_MODE_KEY) !== false
      this._request = null
      this._overviewRequest = null
      this.resetCookNotes()
      this.setData({
        ...featureData, labelA:'',labelB:'',toolsOpen: false, modelAvailable: false, modelConsent: false, kitchenAvailable: false, modelInfo: 'checking', draft: '', busy: '', error: '', messages: [],
        examplesOpen: false, proposal: null, smartPanelLabel: '', cancelChoices: [], showCancelPicker: false, selectedCancelId: ''
      })
    }
    const localTable = !paired && app.globalData && app.globalData.cloudConfigured === false
    this.setData({ paired, localTable:!!localTable, ...(localTable?{tableOpen:true}:{}) })
    if(this.data.fridgeOnly){
      if(paired&&!this.data.fridgeOpen)return this.refreshFridge()
      return
    }
    if (paired) {
      const today=this._ready&&this.data.overviewMode==='today'&&this.data.overviewExpanded
      return Promise.all([this.loadInfo(), this.sharedMenuOnShow(), today?this.openKitchenToday():this.loadDefaultOverview()])
    }
  },
  async onReady() {
    this._ready = true
    const entry=this._entry
    this._entry=null
    if(this.data.fridgeOnly)return
    await this.loadDefaultOverview()
    if(!entry||!this._visible||!this.isCurrentAccount()||entry.session!==app._sessionVersion)return
    const {from,meal}=entry
    this.setData({mealType:meal})
    if(from==='chat'||from==='media')return this.scrollToKitchen('#assistant-composer')
    if(from==='weekly'||from==='plan'){
      this.quickWeek()
      if(from==='weekly')return
      await this.readWeek()
      if(!this._visible||!this.isCurrentAccount()||!this.data.weekSaved)return
      const now=new Date(Date.now()+28800000).toISOString().slice(0,10)
      const index=this.data.weekPlan.slots.findIndex(x=>x.date===now&&x.meal===meal&&x.dishes.length)
      if(index>=0)return this.orderWeek({currentTarget:{dataset:{index}}})
      return this.setData({weekError:'今天这餐的计划已变，请重新选择。'})
    }
    if(from!=='table')return
    this.setData({tableOpen:true})
    const request=this.begin('together')
    if(!request)return
    try{
      const pair=await app.coupleAction('together',{op:'get'})
      if(!this.current(request)||!this._visible)return
      const {a,b,time,labelA,labelB}=require('../../utils/together').fields(pair,meal,app.getAccount())
      this.setData({tableForm:{...this.data.tableForm,a,b,time},fridgeUse:true,labelA,labelB})
    }catch(_){
      if(this.current(request))this.setData({tableError:'暂时没能同步两人的口味，先核对条件再配餐吧。'})
      return
    }finally{this.finish(request)}
    if(this._visible&&this.isCurrentAccount())return this.planTable()
  },
  loadDefaultOverview() {
    if (this._ready && this.data.paired && !this.data.overviewMode) return this.openKitchenToday()
  },
  onHide() {
    this._visible=false
    if(this._media&&this.data.mediaStatus!=='choosing')this.cancelMedia()
  },
  onUnload() {
    if(this._media)this.cancelMedia()
    this._visible = false
    this._scope = null
    this._request = null
    this._overviewRequest = null
    this._cookNotesRequest = null
    this._sharedMenuRequest = null
  },
  isCurrentAccount() { return !!this._scope && accountScope(app.getAccount()) === this._scope },
  goCouple() { wx.navigateTo({ url: '/pages/couple/couple' }) },

  async loadInfo() {
    const scope = this._scope
    const key = this._infoKey = {}
    try {
      const result = await app.coupleAction('assistant', { op: 'info' })
      if (!this._visible || this._scope !== scope || this._infoKey !== key) return
      const modelAvailable = result.modelAvailable === true && result.modelProvider === MODEL_PROVIDER
      this.setData({
        mediaAvailable:result.mediaAvailable===true,
        modelAvailable, kitchenAvailable: modelAvailable && result.kitchenAvailable === true,
        modelConsent: modelAvailable && this._preferSmart,
        modelInfo: modelAvailable ? 'ready' : 'unconfigured'
      })
    } catch (_) {
      if (this._visible && this._scope === scope && this._infoKey === key) this.setData({ mediaAvailable:false, modelAvailable: false, modelConsent: false, kitchenAvailable: false, modelInfo: 'error' })
    }
  },

  toggleTools() {
    if (!this._visible || !this.data.paired || this.data.busy || this.data.sharedMenuBusy ||
        this.data.cookNotesBusy || this.data.ingredientsBusy) return
    if (!this.data.toolsOpen) {
      this.setData({ toolsOpen: true })
      return
    }
    this.closeSharedMenu()
    this.closeCookNotes()
    this.closeIngredients()
    this.setData({ toolsOpen: false })
  },

  toggleModel() {
    if (!this._visible || !this.data.paired || !this.data.toolsOpen || !this.data.modelAvailable || this.data.busy ||
        accountScope(app.getAccount()) !== this._scope) return
    this._preferSmart = !this.data.modelConsent
    this._smartTurns = []
    this._kitchenContext = null
    this._lastLookupAt = Date.now()
    this._mealContext = null
    this._smartPanel = null
    if (app.setStorageSync) app.setStorageSync(SMART_MODE_KEY, this._preferSmart)
    this.setData({ modelConsent: this._preferSmart, smartPanelLabel: '' })
  },

  pickMeal(event) { const mealType = dataset(event).meal; if (!this.data.busy && MEAL[mealType]) { if(this.data.proposal)this.dismissAddPreview(); this.setData({ mealType }) } },
  toggleExamples() { this.setData({ examplesOpen: !this.data.examplesOpen }) },
  pickExample(event) {
    if (!this.data.busy) {
      this.updateDraft(cleanText(dataset(event).text))
      this.setData({ examplesOpen: false }, () => this.scrollToKitchen('#assistant-composer'))
    }
  },
  typeDraft(event) {
    if (this.data.busy) return
    this.updateDraft(String(event && event.detail ? event.detail.value : ''))
  },
  updateDraft(value) {
    this.setData({ draft: value.slice(0, MAX_MESSAGE), error: '' })
    if (this.data.proposal || this.data.cancelChoices.length) this.discardProposal()
  },

  pushMessages(...newMessages) {
    const next = newMessages.map(([side, text, usedModel]) => ({
      side, text, usedModel: usedModel === true, id: 'msg-' + (++this._messageId),
      ...(side !== 'user' ? displayReply(text) : {})
    }))
    const messages = this.data.messages.concat(next).slice(-MAX_RENDERED)
    const latest = next[next.length - 1]
    this.setData({ messages }, () => {
      if (latest.side !== 'user') this.scrollToKitchen('#' + latest.id)
    })
  },
  toggleReplyCode(event) {
    const index = this.data.messages.findIndex(message => message.id === dataset(event).id && message.moreCodeCount)
    if (index < 0) return
    const messages = this.data.messages.slice()
    messages[index] = { ...messages[index], codeExpanded: !messages[index].codeExpanded }
    this.setData({ messages })
  },
  copyReplyCode(event) {
    const { id, part } = dataset(event)
    const message = this.data.messages.find(item => item.id === id)
    const code = message && message.parts && message.parts[part]
    if (code && code.kind === 'code') wx.setClipboardData({ data: code.text })
  },

  begin(op) {
    if (this.data.busy || !this._visible || !this.data.paired || !this._scope) return null
    if (!this.isCurrentAccount()) {
      this.onShow()
      return null
    }
    const request = { op, scope: this._scope }
    this._request = request
    this.setData({ busy: op, error: '' })
    return request
  },
  current(request) {
    return this._request === request && this._scope === request.scope && accountScope(app.getAccount()) === request.scope
  },
  finish(request) {
    if (this._request !== request) return
    this._request = null
    this.setData({ busy: '' })
  },

  async send() {
    const text = cleanText(this.data.draft)
    if (!text || this.data.sharedMenuBusy || this.data.modelInfo === 'checking') return
    if (/^(?:帮我(?:们)?|给我(?:们)?)?(?:安排|规划|排|生成|做)(?:一下|个|一份)?(?:一周|七天|7天)(?:的)?(?:菜单|食谱|晚餐|午餐|午晚餐)?[！!。]?$/.test(text) && this.data.paired && !this.data.busy){
      this.setData({draft:'',weekMode:/午晚餐/.test(text)?'both':/午餐/.test(text)?'breakfast':'dinner'})
      this.pushMessages(['user',text])
      return this.generateWeek()
    }
    if (tableUi.route(text,this.data.tableOpen)) return this.tableTalk(text)
    const smart = this.data.modelAvailable && this.data.modelConsent
    if (!smart && this._visible && this.data.paired && !this.data.busy) {
      const overview = kitchenOverviewUi.overviewIntent(text)
      if (overview) {
        this.discardProposal()
        this.setData({ draft: '', error: '' })
        this.pushMessages(['user', text])
        const request = this.loadKitchenOverview(overview)
        this.scrollToKitchen('#assistant-overview')
        return request
      }
      if (this.swapSharedMenuByPhrase(text)) {
        this.discardProposal()
        this.setData({ draft: '', error: '' })
        this.pushMessages(['user', text], ['assistant', '换菜结果会显示在今日推荐里。'])
        return
      }
    }
    if (!smart && this._visible && this.data.paired && !this.data.busy &&
        /^(?:(?:布布(?:管家)?)[，,：:\s]*)?(?:(?:今天晚上|今晚|今天的?晚餐|晚餐|晚上)(?:可以)?(?:吃(?:点)?(?:什么|啥)(?:好)?|有(?:什么|啥)(?:好吃的|推荐))|(?:推荐(?:一下)?|看看)(?:今天的?|今晚的?)?晚餐|双人菜单)[呀啊呢吗？?！!。\s]*$/.test(text)) {
      this.discardProposal()
      this.setData({ draft: '', error: '', toolsOpen: true })
      this.pushMessages(['user', text], ['assistant', '来看看今天的双人晚餐吧。你们可以分别点心，选好再加入草稿。'])
      return this.openSharedMenu()
    }
    const request = this.begin('chat')
    if (!request) return
    this.discardProposal(true)
    this.setData(kitchenWebUi.data)
    let nextPanel
    try {
      const kitchenContext = smart && this.currentKitchenContext()
      const cancelHint = /取消|撤销|撤掉|退掉|不要了|不想要了|不用了/.test(text)
      const recentOrder = cancelHint && app.recentKitchenOrder && app.recentKitchenOrder()
      const settings = {
        modelConsent: smart,
        modelProvider: MODEL_PROVIDER,
        ...(smart ? { smartTools: true, ...(this.data.kitchenAvailable ? { kitchenConsent: true } : {}) } : {})
      }
      let result = await app.coupleAction('assistant', {
        op: 'chat', text, mealType: this.data.mealType, ...settings,
        ...(smart && this._smartTurns.length ? { turns: this._smartTurns } : {}),
        ...(kitchenContext ? { kitchenContext } : {}),
        ...(smart && this._mealContext ? { mealContext: this._mealContext } : {}),
        ...(recentOrder ? { recentOrder } : {}),
        ...(this._cancelContext ? { cancelContext: this._cancelContext } : {}),
        ...(cancelHint && this._pendingOrderPreview ? { pendingOrderPreview: true } : {})
      })
      if (!this.current(request)) return
      if (smart && result.lookup) {
        this._kitchenContext = null
        this._lastLookupAt = Date.now()
        result = { ...await app.coupleAction('assistant', { op: 'smartLookup', text, lookup: result.lookup, ...settings }), usedModel: true }
        if (!this.current(request)) return
        if (result.kitchenContext) this.rememberKitchenContext(result.kitchenContext)
      }
      nextPanel = smart ? result.panel : null
      if (nextPanel && nextPanel.name === 'planner') nextPanel = {...nextPanel, sourceText:text}
      let reply = cleanText(result.reply)
      if (smart && result.usedModel && this._smartPanel &&
          /^(?:(?:怎么|还是|好像))?(?:没有|没)(?:打开|看到)(?:呀|啊|吗|呢)?[。？?!！]*$/.test(text)) {
        nextPanel = { name: this._smartPanel }
        reply = '来，布布再带你去看看「' + SMART_PANELS[this._smartPanel].label + '」。'
      }
      if (!reply) throw Error('未收到布布的回答，请重试。')
      this.pushMessages(['user', text], ['assistant', reply, result.usedModel])
      if (smart && result.modelTurn) this._smartTurns = this._smartTurns.concat({ question: text, answer: reply }).slice(-2)
      else this._smartTurns = []
      this._smartPanel = null
      this.showKitchenResult(result)
      this.setData({ draft: '', smartPanelLabel: '' })
      this._cancelContext = result.cancelContext || null
      this._mealContext = smart && result.mealContext || null
      const proposal = displayProposal(result.proposal, 0)
      this._pendingOrderPreview = !!proposal && proposal.kind === 'add'
      const choices = Array.isArray(result.cancelChoices) ? result.cancelChoices : []
      const cancelChoices = choices.map(displayProposal).filter(x => x && x.kind === 'cancel')
      if (proposal && proposal.kind === 'cancel' && !cancelChoices.length) cancelChoices.push(proposal)
      if (cancelChoices.length) {
        this.setData({ cancelChoices, showCancelPicker: this._visible, selectedCancelId: cancelChoices.length === 1 ? cancelChoices[0].choiceId : '' })
      } else if (proposal && proposal.kind === 'add') {
        this.setData({ proposal }, () => this.scrollToKitchen('#assistant-order-preview'))
      }
    } catch (err) {
      if (this.current(request)) this.setData({ error: err.message || '消息未发送，请重试。' })
    } finally {
      this.finish(request)
    }
    if (nextPanel && this._visible && request.scope === accountScope(app.getAccount())) return this.runSmartPanel(nextPanel)
  },

  rememberKitchenContext(value) {
    this._kitchenContext = { value, version: app._sessionVersion, at: Date.now() }
  },
  currentKitchenContext() {
    const recent = typeof app.recentSavedKitchenDish === 'function' ? app.recentSavedKitchenDish() : null
    const current = this._kitchenContext
    const context = recent && recent.at >= this._lastLookupAt && (!current || recent.at > current.at) ? recent : current
    if (!context || context.version !== app._sessionVersion || Date.now() - context.at >= MENU_CONTEXT_TTL) return null
    return context.value
  },

  scrollToKitchen(selector) {
    if (!selector || !this._visible || accountScope(app.getAccount()) !== this._scope || typeof wx.pageScrollTo !== 'function') return
    wx.pageScrollTo({ selector, offsetTop: -(this.data.navTop + this.data.navHeight), duration: 180 })
  },
  retrySmartPanel() {
    if (this._smartPanel) return this.runSmartPanel({ name: this._smartPanel })
  },
  runSmartPanel(panel) {
    if(panel.name==='planner')return this.tableTalk(panel.sourceText||'',panel.fields||{})
    const name = panel.name === 'swap' ? 'shared_menu' : panel.name
    const entry = SMART_PANELS[name]
    if (!Object.prototype.hasOwnProperty.call(SMART_PANELS, name) || !this._visible || this.data.busy || accountScope(app.getAccount()) !== this._scope) return
    this._smartPanel = name
    if (entry.toolsOpen) this.setData({ toolsOpen: true })
    const swap = panel.name === 'swap' && this.swapSharedMenuByPhrase(panel.request || '')
    const request = swap ? undefined : this[entry.open]()
    this.setData({ smartPanelLabel: entry.label }, () => {
      if (this.data[entry.visible]) this.scrollToKitchen(entry.target)
    })
    return request
  },

  async previewTable(){
    if(!this.readyTable())return
    const request=this.begin('table-preview')
    if(!request)return
    this.discardProposal(true)
    this.setData({tableError:''})
    try{
      const result=await app.coupleAction('assistant',{op:'prepareTable',date:this.data.tableDate,
        mealType:this.data.mealType,dishIds:this.data.tableResult.dishes.map(d=>d.id)})
      if(!this.current(request)||!this._visible)return
      const proposal=displayProposal(result.proposal,0)
      if(!proposal||proposal.kind!=='add')throw Error(result.reply||'请重新核对这桌菜。')
      this._pendingOrderPreview=true
      this.pushMessages(['assistant',result.reply])
      this.setData({proposal},()=>this.scrollToKitchen('#assistant-order-preview'))
    }catch(err){
      if(this.current(request))this.setData({tableError:err.message||'未能预览点单，请重新配餐。'})
    }finally{this.finish(request)}
  },

  async pickMenuSearchDish(event) {
    const dishId = dataset(event).id
    if (!this.data.menuSearch.some(dish => dish.id === dishId)) return
    const request = this.begin('menu-pick')
    if (!request) return
    try {
      const result = await app.coupleAction('assistant', { op: 'prepareMenuPick', dishId, mealType: this.data.mealType })
      if (!this.current(request)) return
      this.discardProposal(true)
      this.pushMessages(['assistant', result.reply])
      const proposal = displayProposal(result.proposal, 0)
      this._pendingOrderPreview = !!proposal
      if (proposal) this.setData({ proposal }, () => this.scrollToKitchen('#assistant-order-preview'))
    } catch (err) {
      if (this.current(request)) this.setData({ error: err.message || '暂时不能准备这道菜，请重试。' })
    } finally {
      this.finish(request)
    }
  },

  discardProposal(force = false) {
    if (this.data.busy && force !== true) return
    this.setData({ proposal: null, cancelChoices: [], selectedCancelId: '', showCancelPicker: false })
  },
  dismissAddPreview() {
    this._pendingOrderPreview = false
    this.discardProposal()
  },
  openCancelSelection() {
    if (!this.data.busy && this.data.cancelChoices.length) this.setData({ showCancelPicker: true, error: '' })
  },
  hideCancelSelection() {
    if (!this.data.busy) this.setData({ showCancelPicker: false, error: '' })
  },
  keepModal() {},
  selectCancel(event) {
    const choiceId = dataset(event).id
    if (!this.data.busy && this.data.showCancelPicker && this.data.cancelChoices.some(item => item.choiceId === choiceId)) {
      this.setData({ selectedCancelId: choiceId, error: '' })
    }
  },
  confirmProposal() {
    if (this.data.proposal && this.data.proposal.kind === 'add') return this.apply(this.data.proposal)
  },
  confirmCancelSelection() {
    if (!this.data.showCancelPicker) return
    const selected = this.data.cancelChoices.find(item => item.choiceId === this.data.selectedCancelId)
    if (selected) return this.apply(selected)
  },
  async apply(proposal) {
    const request = this.begin('apply')
    if (!request) return
    try {
      const result = await app.coupleAction('assistant', { op: 'apply', token: proposal.token })
      if (!this.current(request)) return
      this.discardProposal(true)
      this._pendingOrderPreview = false
      this._cancelContext = null
      if (result.order && typeof app.cacheOrderResult === 'function') app.cacheOrderResult({ data: result.order }, undefined, true)
      if (result.order && proposal.weekSlot && app.globalData) {
        app.globalData.kitchenOrderTarget={date:result.order.date,mealType:result.order.mealType,version:app._sessionVersion}
      }
      if (result.removedOrderId && typeof app.cacheOrderResult === 'function') app.cacheOrderResult({ data: null }, result.removedOrderId)
      app.globalData.needRefreshOrder = true
      app.globalData.needRefreshOrders = true
      this.pushMessages(['assistant', cleanText(result.reply) || '已处理。'])
      if (this.data.overviewMode === 'today' && this.data.overviewExpanded) this.refreshKitchenOverview()
    } catch (err) {
      if (this.current(request)){
        if(proposal.weekSlot&&['STALE_WEEK','WEEK_CHANGED'].includes(err.code)){
          this._pendingOrderPreview=false
          this.discardProposal(true)
          this.setData({weekError:err.message})
        }
        this.setData({ error: err.message || '没有改动订单，请重试。' })
      }
    } finally {
      this.finish(request)
    }
  }
})

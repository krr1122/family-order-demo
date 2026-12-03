const sharedMenuUi = require('./shared-menu')
const ingredientsUi = require('./ingredients')
const cookNotesUi = require('./cook-notes')
const featureData = { ...sharedMenuUi.data, ...ingredientsUi.data, ...cookNotesUi.data }
const app = getApp()
const MODEL_PROVIDER = 'deepseek-flash'
const MAX_MESSAGE = 300
const MAX_RENDERED = 40
const MEAL = { breakfast: '午餐', dinner: '晚餐' }

function dataset(event) { return event && event.currentTarget ? event.currentTarget.dataset : {} }
function cleanText(value) { return typeof value === 'string' ? value.trim() : '' }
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
  ...sharedMenuUi.methods,
  ...ingredientsUi.methods,
  ...cookNotesUi.methods,
  data: {
    ...featureData,
    paired: false, toolsOpen: false, modelAvailable: false, modelConsent: false, modelInfo: 'checking', busy: '', error: '',
    draft: '', mealType: 'breakfast', messages: [], scrollTarget: '', proposal: null,
    cancelChoices: [], showCancelPicker: false, selectedCancelId: '',
    examples: ['今天谁做饭？', '吐槽一下今晚菜单', '这周喜欢和不喜欢什么？', '记住我不喜欢香菜', '介绍一下可乐鸡翅', '午餐和昨天一样', '取消我点的单']
  },

  onShow() {
    this._visible = true
    const account = app.getAccount()
    const paired = !!(account && account.paired)
    const scope = paired ? [account.pairId, account.memberId, account.openId].join('|') : ''
    if (scope !== this._scope) {
      this._scope = scope
      this._messageId = 0
      this._request = null
      this.resetCookNotes()
      this.setData({
        ...featureData, toolsOpen: false, modelAvailable: false, modelConsent: false, modelInfo: 'checking', draft: '', busy: '', error: '', messages: [],
        scrollTarget: '', proposal: null, cancelChoices: [], showCancelPicker: false, selectedCancelId: ''
      })
    }
    this.setData({ paired })
    if (paired) return Promise.all([this.loadInfo(), this.sharedMenuOnShow()])
  },
  onHide() { this._visible = false },
  onUnload() { this._visible = false; this._scope = null; this._request = null; this._cookNotesRequest = null; this._sharedMenuRequest = null },
  goCouple() { wx.navigateTo({ url: '/pages/couple/couple' }) },

  async loadInfo() {
    const scope = this._scope
    const key = this._infoKey = {}
    try {
      const result = await app.coupleAction('assistant', { op: 'info' })
      if (!this._visible || this._scope !== scope || this._infoKey !== key) return
      const modelAvailable = result.modelAvailable === true && result.modelProvider === MODEL_PROVIDER
      this.setData({ modelAvailable, modelConsent: modelAvailable && this.data.modelConsent, modelInfo: modelAvailable ? 'ready' : 'unconfigured' })
    } catch (_) {
      if (this._visible && this._scope === scope && this._infoKey === key) this.setData({ modelAvailable: false, modelConsent: false, modelInfo: 'error' })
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
    if (!this._visible || !this.data.paired || !this.data.toolsOpen || !this.data.modelAvailable || this.data.busy) return
    if (this.data.modelConsent) { this.setData({ modelConsent: false }); return }
    const scope = this._scope
    wx.showModal({
      title: '开启布布小助手聪明模式？',
      content: '仅本次会话生效，不设每日次数上限。当前消息可能发给 DeepSeek Flash，API 按量计费。不会附带历史、订单或情侣空间内容，请别发送敏感信息。',
      confirmText: '本次开启',
      cancelText: '继续不用',
      success: ({ confirm }) => {
        if (confirm && this._visible && scope === this._scope && this.data.toolsOpen && this.data.modelAvailable && !this.data.busy) {
          this.setData({ modelConsent: true })
        }
      }
    })
  },

  pickMeal(event) { const mealType = dataset(event).meal; if (!this.data.busy && MEAL[mealType]) this.setData({ mealType }) },
  pickExample(event) {
    if (!this.data.busy) this.updateDraft(cleanText(dataset(event).text))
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
    const next = newMessages.map(([side, text, usedModel]) => ({ side, text, usedModel: usedModel === true, id: 'msg-' + (++this._messageId) }))
    const messages = this.data.messages.concat(next).slice(-MAX_RENDERED)
    this.setData({ messages, scrollTarget: messages[messages.length - 1].id })
  },

  begin(op) {
    if (this.data.busy || !this._visible || !this.data.paired || !this._scope) return null
    const request = { op, scope: this._scope }
    this._request = request
    this.setData({ busy: op, error: '' })
    return request
  },
  current(request) {
    const account = app.getAccount()
    const scope = account && account.paired ? [account.pairId, account.memberId, account.openId].join('|') : ''
    return this._request === request && this._scope === request.scope && scope === request.scope
  },
  finish(request) {
    if (!this.current(request)) return
    this._request = null
    this.setData({ busy: '' })
  },

  async send() {
    const text = cleanText(this.data.draft)
    if (!text) return
    if (this._visible && this.data.paired && !this.data.busy &&
        /^(?:(?:布布(?:管家)?)[，,：:\s]*)?(?:(?:今天晚上|今晚|今天的?晚餐|晚餐|晚上)(?:可以)?(?:吃(?:点)?(?:什么|啥)(?:好)?|有(?:什么|啥)(?:好吃的|推荐))|(?:推荐(?:一下)?|看看)(?:今天的?|今晚的?)?晚餐|双人菜单)[呀啊呢吗？?！!。\s]*$/.test(text)) {
      this.discardProposal()
      this.setData({ draft: '', error: '', toolsOpen: true })
      this.pushMessages(['user', text], ['assistant', '来看看今天的双人晚餐吧。你们可以分别点心，选好再加入草稿。'])
      return this.openSharedMenu()
    }
    const request = this.begin('chat')
    if (!request) return
    this.discardProposal(true)
    try {
      const result = await app.coupleAction('assistant', {
        op: 'chat', text, mealType: this.data.mealType,
        modelConsent: !!(this.data.modelAvailable && this.data.modelConsent),
        modelProvider: MODEL_PROVIDER
      })
      if (!this.current(request)) return
      const reply = cleanText(result.reply)
      if (!reply) throw Error('未收到布布的回答，请重试。')
      this.pushMessages(['user', text], ['assistant', reply, result.usedModel])
      this.setData({ draft: '' })
      const proposal = displayProposal(result.proposal, 0)
      const choices = Array.isArray(result.cancelChoices) ? result.cancelChoices : []
      const cancelChoices = choices.map(displayProposal).filter(x => x && x.kind === 'cancel')
      if (proposal && proposal.kind === 'cancel' && !cancelChoices.length) cancelChoices.push(proposal)
      if (cancelChoices.length) {
        this.setData({ cancelChoices, showCancelPicker: this._visible, selectedCancelId: cancelChoices.length === 1 ? cancelChoices[0].choiceId : '' })
      } else if (proposal && proposal.kind === 'add') this.setData({ proposal })
    } catch (err) {
      if (this.current(request)) this.setData({ error: err.message || '消息未发送，请重试。' })
    } finally {
      this.finish(request)
    }
  },

  discardProposal(force = false) {
    if (this.data.busy && force !== true) return
    this.setData({ proposal: null, cancelChoices: [], selectedCancelId: '', showCancelPicker: false })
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
      if (result.order && typeof app.cacheOrderResult === 'function') app.cacheOrderResult({ data: result.order })
      if (result.removedOrderId && typeof app.cacheOrderResult === 'function') app.cacheOrderResult({ data: null }, result.removedOrderId)
      app.globalData.needRefreshOrder = true
      app.globalData.needRefreshOrders = true
      this.pushMessages(['assistant', cleanText(result.reply) || '已处理。'])
    } catch (err) {
      if (this.current(request)) this.setData({ error: err.message || '没有改动订单，请重试。' })
    } finally {
      this.finish(request)
    }
  }
})

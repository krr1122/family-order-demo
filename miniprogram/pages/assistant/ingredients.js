const app = getApp()
const MAX_DISHES = 8
const MAX_CHOICES = 100
const data = {
  ingredientsOpen: false, ingredientsBusy: '', ingredientsError: '', ingredientsNotice: '',
  ingredientsDishIds: [], ingredientsChoices: [], ingredientsDate: '', ingredientsPreviewed: false,
  ingredientSource:null, ingredientRevision:'', ingredientPrevious:'',
  ingredientRows: [], ingredientWanted: 0, ingredientsUnknown: []
}
const dataset = event => event && event.currentTarget && event.currentTarget.dataset || {}
const uniqueIds = input => Array.isArray(input) ? [...new Set(input.filter(id => typeof id === 'string' && id.length && id.length <= 160))].slice(0, MAX_DISHES) : []
const dateValid = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)

function boundedRequest(pending, request, ms, message) {
  let timer
  const deadline = new Promise((_, reject) => {
    request.cancelWait = () => reject(new Error(message))
    timer = setTimeout(request.cancelWait, ms)
  })
  return Promise.race([pending, deadline]).finally(() => {
    clearTimeout(timer)
    request.cancelWait = null
  })
}

const methods = {
  openIngredients() { return this.openIngredientsForDishes() },
  async openIngredientsForDishes(dishes, source=null) {
    if (!this._visible || !this.data.paired || this.data.ingredientsBusy || this.data.busy) return
    const ids = uniqueIds(dishes)
    const request = this.begin('ingredients')
    if (!request) return
    this.setData({ ...data, ingredientSource:source, ingredientsOpen: true, ingredientsDishIds: ids, ingredientsBusy: ids.length ? 'preview' : 'dishes' })
    try {
      if (ids.length) {
        await this.readIngredientPreview(ids, request)
      } else {
        const list = typeof app.fetchAllCloudDishes === 'function' && app.globalData && app.globalData.db
          ? app.fetchAllCloudDishes(app.globalData.db)
          : app.coupleAction('data', { op: 'get', collection: 'dishes', where: { isActive: true }, limit: MAX_CHOICES })
            .then(result => result.data)
        const all = await boundedRequest(list, request, 12000, '读取菜单超时，请重试。')
        if (!this.current(request)) return
        const ingredientsChoices = (Array.isArray(all) ? all : []).filter(x => x && x.isActive !== false &&
          typeof x._id === 'string' && typeof x.name === 'string' && x.name.trim()).map(x => ({ id: x._id, name: x.name, selected: false }))
        this.setData({ ingredientsChoices, ingredientsError: ingredientsChoices.length ? '' : '菜单还没有可选的菜。' })
      }
    } catch (error) {
      if (this.current(request)) this.setData({ ingredientsError: error.message || '暂时不能读取食材，请重试。' })
    } finally {
      if (this._request === request) this.setData({ ingredientsBusy: '' })
      this.finish(request)
    }
  },
  closeIngredients() {
    if (this.data.ingredientsBusy === 'add') return
    const request = this._request
    if (request && request.op === 'ingredients') {
      this.finish(request)
      if (request.cancelWait) request.cancelWait()
    }
    this.setData({ ...data })
  },
  retryIngredients() { return this.openIngredientsForDishes(this.data.ingredientsDishIds,this.data.ingredientSource) },
  toggleIngredientDish(event) {
    if (!this.data.ingredientsOpen || this.data.ingredientsBusy || this.data.ingredientsPreviewed) return
    const id = dataset(event).id
    const choice = this.data.ingredientsChoices.find(row => row.id === id)
    if (!choice) return
    if (!choice.selected && this.data.ingredientsDishIds.length >= MAX_DISHES) {
      this.setData({ ingredientsError: '一次最多选 8 道菜。' })
      return
    }
    const ingredientsChoices = this.data.ingredientsChoices.map(row => row.id === id ? { ...row, selected: !row.selected } : row)
    this.setData({ ingredientsChoices, ingredientsDishIds: ingredientsChoices.filter(row => row.selected).map(row => row.id), ingredientsError: '' })
  },
  async readIngredientPreview(ids, request) {
    const pending = app.coupleAction('menuShopping', { op: 'preview', dishIds: ids, ...(this.data.ingredientSource||{}) })
    const result = await boundedRequest(pending, request, 12000, '整理食材超时，请重试。')
    if (!this.current(request)) return
    if (!result || !dateValid(result.date) || !Array.isArray(result.ingredients)) throw Error('未能读取有效的食材清单。')
    const atHome = new Set(Array.isArray(result.atHome) ? result.atHome : [])
    const ingredientRows = result.ingredients.filter(x => x && typeof x.name === 'string' && x.name.trim()).map(x => ({
      name: x.name, detail: typeof x.detail === 'string' ? x.detail : '', have: atHome.has(x.name)
    }))
    this.setData({
      ingredientRevision:result.revision || '',
      ingredientPrevious:(result.previous||[]).join('、'),
      ingredientsDate: result.date, ingredientsPreviewed: true, ingredientRows, ingredientWanted: ingredientRows.filter(row => !row.have).length,
      ingredientsUnknown: Array.isArray(result.unknownDishes) ? result.unknownDishes : []
    })
  },
  async previewIngredients() {
    if (!this.data.ingredientsOpen || this.data.ingredientsBusy || !this.data.ingredientsDishIds.length) return
    const request = this.begin('ingredients')
    if (!request) return
    this.setData({ ingredientsBusy: 'preview', ingredientsError: '' })
    try { await this.readIngredientPreview(this.data.ingredientsDishIds, request) }
    catch (error) { if (this.current(request)) this.setData({ ingredientsError: error.message || '暂时不能读取食材，请重试。' }) }
    finally {
      if (this._request === request) this.setData({ ingredientsBusy: '' })
      this.finish(request)
    }
  },
  toggleIngredientHave(event) {
    if (!this.data.ingredientsOpen || !this.data.ingredientsPreviewed || this.data.ingredientsBusy || this.data.ingredientsNotice) return
    const index = Number(dataset(event).index)
    if (!Number.isInteger(index) || index < 0 || index >= this.data.ingredientRows.length) return
    const ingredientRows = this.data.ingredientRows.map((row, i) => i === index ? { ...row, have: !row.have } : row)
    this.setData({ ingredientRows, ingredientWanted: ingredientRows.filter(row => !row.have).length })
  },
  async addMissingIngredients() {
    if (!this.data.ingredientsOpen || !this.data.ingredientsPreviewed || this.data.ingredientsBusy || this.data.ingredientsNotice) return
    const source=this.data.ingredientSource
    const revision=this.data.ingredientRevision
    if(source && revision && this.data.ingredientsUnknown.length){
      this.setData({ingredientsError:'这组菜有未登记的食材，请先补齐。上次采购仍然保留。'})
      return
    }
    const names = this.data.ingredientRows.filter(row => !row.have).map(row => row.name)
    const haveNames = this.data.ingredientRows.filter(row => row.have).map(row => row.name)
    if (!names.length && !haveNames.length) return
    const request = this.begin('ingredients')
    if (!request) return
    this.setData({ ingredientsBusy: 'add', ingredientsError: '' })
    try {
      const pending = app.coupleAction('menuShopping', { op: 'add', date: this.data.ingredientsDate, dishIds: this.data.ingredientsDishIds, names, haveNames,
        ...(source && revision ? {...source,op:'replaceTable',revision} : {}) })
      const sync=await boundedRequest(pending, request, 22000, '同步超时，请先打开采购清单核对结果。')
      if (this.current(request)) this.setData({ ingredientsNotice: source && revision ? '已同步这顿的采购。新增 '+(sync.addedCount||0)+' 项，移除 '+(sync.removed||[]).length+' 项。' : names.length ? '已同步到今天的共享采购清单。家里已有的食材不列入待采购。' : '已同步家里已有的食材，没新增采购项。' })
    } catch (error) {
      if (this.current(request)) this.setData({ ingredientsError: error.message || '这次没有更新采购清单，请刷新后重试。' })
    } finally {
      if (this._request === request) this.setData({ ingredientsBusy: '' })
      this.finish(request)
    }
  },
  goIngredientShopping() {
    if (this.data.ingredientsNotice) wx.navigateTo({ url: '/pages/cooking/cooking' })
  }
}

module.exports = { data, methods }

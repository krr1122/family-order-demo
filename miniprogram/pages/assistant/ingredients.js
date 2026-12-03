const app = getApp()
const MAX_DISHES = 8
const MAX_CHOICES = 100
const data = {
  ingredientsOpen: false, ingredientsBusy: '', ingredientsError: '', ingredientsNotice: '',
  ingredientsDishIds: [], ingredientsChoices: [], ingredientsDate: '', ingredientsPreviewed: false,
  ingredientRows: [], ingredientWanted: 0, ingredientsUnknown: []
}
const dataset = event => event && event.currentTarget && event.currentTarget.dataset || {}
const uniqueIds = input => Array.isArray(input) ? [...new Set(input.filter(id => typeof id === 'string' && id.length && id.length <= 160))].slice(0, MAX_DISHES) : []
const dateValid = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)

const methods = {
  openIngredients() { return this.openIngredientsForDishes() },
  async openIngredientsForDishes(dishes) {
    if (!this._visible || !this.data.paired || this.data.ingredientsBusy || this.data.busy) return
    const ids = uniqueIds(dishes)
    const request = this.begin('ingredients')
    if (!request) return
    this.setData({ ...data, ingredientsOpen: true, ingredientsDishIds: ids, ingredientsBusy: ids.length ? 'preview' : 'dishes' })
    try {
      if (ids.length) {
        await this.readIngredientPreview(ids, request)
      } else {
        const all = typeof app.fetchAllCloudDishes === 'function' && app.globalData && app.globalData.db
          ? await app.fetchAllCloudDishes(app.globalData.db)
          : (await app.coupleAction('data', { op: 'get', collection: 'dishes', where: {isActive: true}, limit: MAX_CHOICES })).data
        if (!this.current(request)) return
        const ingredientsChoices = (Array.isArray(all) ? all : []).filter(x => x && x.isActive !== false &&
          typeof x._id === 'string' && typeof x.name === 'string' && x.name.trim()).map(x => ({ id: x._id, name: x.name, selected: false }))
        this.setData({ ingredientsChoices, ingredientsError: ingredientsChoices.length ? '' : '菜单还没有可选的菜。' })
      }
    } catch (error) {
      if (this.current(request)) this.setData({ ingredientsError: error.message || '暂时不能读取食材，请重试。' })
    } finally {
      if (this.current(request)) this.setData({ ingredientsBusy: '' })
      this.finish(request)
    }
  },
  closeIngredients() {
    if (!this.data.ingredientsBusy) this.setData({ ...data })
  },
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
    const result = await app.coupleAction('menuShopping', { op: 'preview', dishIds: ids })
    if (!this.current(request)) return
    if (!result || !dateValid(result.date) || !Array.isArray(result.ingredients)) throw Error('未能读取有效的食材清单。')
    const atHome = new Set(Array.isArray(result.atHome) ? result.atHome : [])
    const ingredientRows = result.ingredients.filter(x => x && typeof x.name === 'string' && x.name.trim()).map(x => ({
      name: x.name, detail: typeof x.detail === 'string' ? x.detail : '', have: atHome.has(x.name)
    }))
    this.setData({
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
      if (this.current(request)) this.setData({ ingredientsBusy: '' })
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
    const names = this.data.ingredientRows.filter(row => !row.have).map(row => row.name)
    const haveNames = this.data.ingredientRows.filter(row => row.have).map(row => row.name)
    if (!names.length && !haveNames.length) return
    const request = this.begin('ingredients')
    if (!request) return
    this.setData({ ingredientsBusy: 'add', ingredientsError: '' })
    try {
      await app.coupleAction('menuShopping', { op: 'add', date: this.data.ingredientsDate, dishIds: this.data.ingredientsDishIds, names, haveNames })
      if (this.current(request)) this.setData({ ingredientsNotice: names.length ? '已同步到今天的共享采购清单。家里已有的食材不列入待采购。' : '已同步家里已有的食材，没新增采购项。' })
    } catch (error) {
      if (this.current(request)) this.setData({ ingredientsError: error.message || '这次没有更新采购清单，请刷新后重试。' })
    } finally {
      if (this.current(request)) this.setData({ ingredientsBusy: '' })
      this.finish(request)
    }
  },
  goIngredientShopping() {
    if (this.data.ingredientsNotice) wx.navigateTo({ url: '/pages/cooking/cooking' })
  }
}

module.exports = { data, methods }

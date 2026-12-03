const { safeText, MODEL } = require('./deepseek')

const CUISINES = new Set(['home', 'fruit', 'drink', 'staple', 'dessert', 'snack'])
const COMMAND_PREFIX = /^(?:布布(?:小助手)?[，,：:\s]*)?(?:(?:请|帮我|我想|我要|想要|想|给我|把|能不能|可以)+\s*)?/
const MENU_NAME = '(?:共享菜单|家庭菜单|我的菜单|菜单|菜谱|菜品库)'
const ADD_DISH = '(?:新加|新增|添加|加上|加入|加)'
const MENU_FIRST = new RegExp('^(?:在|往|向)?' + MENU_NAME + '(?:里|中)?[，, ]*(?:帮我)?' + ADD_DISH + '(?:一[道个份])?(?:菜品[：:]?)?\\s*(.*)$')
const MENU_LAST = new RegExp('^' + ADD_DISH + '(?:一[道个份])?(?:菜品[：:]?)?\\s*(.*?)\\s*(?:加)?(?:进|入|到|在|放进)' + MENU_NAME + '(?:里|中)?$')
const NAME_FIRST = new RegExp('^(.+?)(?:新增|加|添加|放)(?:进|入|到|在)' + MENU_NAME + '(?:里|中)?$')

function menuIntent(text) {
  const clean = text.trim().replace(COMMAND_PREFIX, '').replace(/[。！!?？]+$/, '').trim()
  const adding = MENU_FIRST.exec(clean) || MENU_LAST.exec(clean) || NAME_FIRST.exec(clean) ||
    /^新增菜品[：:\s]*(.*)$/.exec(clean)
  if (adding) {
    const name = adding[1].trim().replace(/^[「『“"']|[」』”"']$/g, '').trim()
    return { task: 'dish', name }
  }
  if (/(?:怎么|如何)(?:做|炒|炖|腌|煎|蒸|煮).*$|(?:配料|食材|做法|火候)(?:有哪些|是什么)$/.test(clean)) return null
  const matches = /(?:推荐|挑|选).*(?:菜|吃|菜单|午饭|晚饭)|(?:菜|饭|菜单).*(?:推荐|选哪|挑哪)|(?:吃(?:点)?(?:什么|啥))(?:菜)?(?:好|合适|比较好)?$/u
  const webRequest = /(?:联网|上网|网上).*(?:菜单|吃|菜)|(?:菜单|吃|菜).*(?:联网|上网|网上)/.test(clean)
  return matches.test(clean) || webRequest ? { task: 'recommend' } : null
}

function brief(value, limit) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
}

function replyFor({ task, name }, answer, options) {
  if (answer && answer.limited === 'interval') return { reply: '连着问得有点快，等几秒再试。' }
  if (answer && answer.error === 'private') return { reply: '把联系方式、健康信息等个人内容去掉后，再告诉我口味或菜名吧。' }
  if (!answer || answer.error === 'search' || !Array.isArray(answer.sources) || !answer.sources.length) {
    return { reply: '这次没拿到联网资料，稍后可以重试。' }
  }

  const result = answer.result || {}
  const kitchenSources = answer.sources
  if (task === 'dish') {
    const lines = Array.isArray(result.ingredients) ? result.ingredients : []
    const ingredients = [...new Set(lines.map(line => brief(line, 30)).filter(Boolean))].slice(0, 16)
    if (!ingredients.length) return { reply: '没有找到这道菜可靠的食材资料。可以试试更具体的菜名或口味。', kitchenSources }
    const dishDraft = {
      name, ingredients, description: brief(result.description, 180),
      cuisine: CUISINES.has(result.cuisine) ? result.cuisine : 'home'
    }
    return { reply: '我把「' + name + '」的参考食材填好了。核对后就可以确认新增。', dishDraft, kitchenSources, usedModel: true }
  }

  const picks = Array.isArray(result.picks) ? result.picks : []
  const menuRecommendations = []
  const seen = new Set()
  for (const pick of picks) {
    if (!pick || !Number.isInteger(pick.n)) continue
    const dish = options[pick.n - 1]
    const reason = brief(pick.reason, 100)
    if (!dish || !reason || seen.has(dish.id)) continue
    seen.add(dish.id)
    menuRecommendations.push({ ...dish, reason })
    if (menuRecommendations.length === 3) break
  }
  return {
    reply: menuRecommendations.length ? '从你们的菜单里，我挑了这几道。' : '现有菜单里暂时没找到贴合这次要求的菜。可以换个口味再问。',
    menuRecommendations, kitchenSources, usedModel: !!menuRecommendations.length
  }
}

function createAssistantMenu({ kitchen, loadMenu, normalizeName, dishView }) {
  return async function assistantMenu(event, text, openId, requestedIntent) {
    const intent = requestedIntent || menuIntent(text)
    if (!intent) return null
    const { task, name, excludeId } = intent
    const dishes = await loadMenu(openId)
    if (task === 'dish') {
      if (!name || /^菜(?:品)?$/.test(name)) return { reply: '想新增哪一道？例如「往菜单里加一道可乐鸡翅」。' }
      if ([...name].length > 50 || /[,，;；、]/.test(name)) return { reply: '一次可以填一道菜，请只告诉我这道菜的名字。' }
      const existing = dishes.find(dish => normalizeName(dish.name) === normalizeName(name))
      if (existing) return { reply: '菜单里已有「' + existing.name + '」，可以到管理页修改它的食材。' }
    }
    const options = [...new Map(dishes.filter(dish => safeText(dish.name))
      .map(dish => [normalizeName(dish.name), dishView(dish)])).values()]
      .filter(dish => dish.id !== excludeId).slice(0, 120)
    if (task === 'recommend' && !options.length) return { reply: '共享菜单里还没有可推荐的菜，可以先新增几道你们常做的菜。' }
    if (typeof kitchen !== 'function') return { reply: '联网查菜暂不可用。可以继续用厨房工具里的双人推荐和菜单管理。' }
    if (event.modelConsent !== true || event.kitchenConsent !== true || event.modelProvider !== MODEL) {
      return { reply: '请在新版「厨房工具」里开启聪明模式，再发一次这条消息，布布就能联网查菜。' }
    }
    const payload = task === 'dish' ? { task, text: name } : { task, text, names: options.map(dish => dish.name) }
    const answer = await kitchen(payload, openId)
    if (answer && answer.error === 'model') return { reply: '刚才查到了资料，布布还没整理出结果。可以稍后重试。' }
    return replyFor(intent, answer, options)
  }
}

module.exports = { createAssistantMenu }

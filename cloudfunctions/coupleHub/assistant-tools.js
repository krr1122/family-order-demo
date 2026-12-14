const stringField = description => ({ type: 'string', description })
const choices = (values, description) => ({ type: 'string', enum: values, description })
function tool(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
}

const SMART_TOOLS = [
  tool('plan_table', '用户要按当下口味、食材、时长配餐时，打开本机配餐器。只能提取这一轮明确说出的条件，不生成菜名、不写入。没有提出的字段省略。点单、查记录和联网搜索使用原工具。', {
    a: stringField('一二想吃的口味或菜名'), b: stringField('布布想吃的口味或菜名'),
    have: stringField('家里现有食材，用顿号分开'), avoid: stringField('明确不吃的食材或口味'),
    minutes: stringField('明确时间上限，转换成分钟数字'), count: choices(['1','2'],'明确要求几道'),
    only: choices(['yes'],'明确表示不能买菜'), fresh: choices(['yes'],'明确要求最近吃过的不要')
  }, []),
  tool('open_kitchen_panel', '打开小程序内的厨房工具。需要看本家的真实安排、排行或搭配时使用。用户明确要点单时，调用 prepare_kitchen_order 准备待确认单。', {
    panel: choices(['today','ranking','shared_menu','swap','saved_meals','ingredients','cook_notes','shopping'],
      'today 今日厨房，ranking 菜品排行，shared_menu 两人选晚餐，swap 推荐只换一道，saved_meals 收藏的搭配，ingredients 整理食材，cook_notes 看本人和搭档记录的做法，shopping 打开采购清单。'),
    request: stringField('仅换菜用。写明第几道、是否不辣或指定食材，例如「第二道换个不辣的」。')
  }, ['panel']),
  tool('ask_kitchen_records', '查询厨房里的真实数据或按用户明确指示记录个人口味。明确说「取消我点的单」时使用 prepare_kitchen_order 的 cancel。直接讲通用菜谱、聊天和学习问题无需用工具。', {
    topic: choices(['cook','orders','week','menu','new_dishes','my_taste','remember_taste'],
      'cook 谁做饭，orders 读取餐次的已确认订单或待确认草稿，包括用户问某一餐草稿的营养、搭配、清淡程度或想评价刚查过的一餐，week 本周两人喜好统计，menu 共享菜单的菜品资料，new_dishes 最近新菜，my_taste 查询自己的口味记忆，remember_taste 明确记住、忘掉或清空个人口味。'),
    request: stringField('需要时写清日期、餐次或菜名。问今晚吃得是否均衡可以用 orders 读取「今晚点了什么菜」。有上一轮餐次时，沿用同一餐再回答。')
  }, ['topic']),
  tool('prepare_kitchen_order', '用户明确要求点单、取消、照昨天点或复用已存搭配时准备本人待确认操作。只准备预览。', {
    operation: choices(['add','cancel','copy_yesterday','reuse_saved'], 'add 加菜，cancel 取消本人的订单（如「取消我点的单」），copy_yesterday 照昨天，reuse_saved 复用指定收藏搭配。'),
    request: stringField('写明用户指定的完整菜名、餐次和日期。可承接本次对话中实际展示的推荐或刚成功保存的菜品。用「今天晚餐点青椒肉丝、可乐鸡翅」这类肯定句，只列最终要点的菜。已保存搭配用「明天晚餐照周五那桌来」这类格式。不要猜不明确的日期、名称或条件。')
  }, ['operation','request']),
  tool('look_up_menu', '联网从现有菜单推荐，或查指定新菜的食材并填草稿。没有指定已有菜单、未要求联网的一般搭配或闲聊可自己回答。', {
    task: choices(['recommend','dish'], 'recommend 联网从现有菜单推荐，dish 往共享菜单新增一道菜的草稿。'),
    dishName: stringField('新增草稿时必须提供用户明确指定的单道菜名。')
  }, ['task'])
]

function validatedTool(value) {
  if (!value || !value.args || typeof value.args !== 'object' || Array.isArray(value.args)) return null
  const def = SMART_TOOLS.find(entry => entry.function.name === value.name)
  if (!def) return null
  const { properties, required } = def.function.parameters
  const args = {}
  for (const key of Object.keys(properties)) {
    const raw = value.args[key]
    if (raw === undefined && !required.includes(key)) continue
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 160) return null
    const clean = raw.normalize('NFKC').trim()
    if (properties[key].enum && !properties[key].enum.includes(clean)) return null
    args[key] = clean
  }
  return { name: value.name, args }
}
module.exports = { SMART_TOOLS, validatedTool }

/* 开饭搭子 | 无网络、无全局会话。参数只属于这一桌。 */
(function (root, build) {
  if (typeof module !== 'undefined' && module.exports) module.exports = build(require('../../utils/food'))
  else root.Kaifan = build(root.KitchenFood)
})(this, function (food) {
  'use strict'
  // 按家常做法估算，时间含简单备菜。已有熟食、冷冻主食等前提写在做法里。
  const rows = [
    ['饺子',18,'主食 清淡','速冻饺子','按包装说明煮熟，馅料需另核对。'],
    ['咖喱鸡肉饭',35,'主食 浓郁 鸡肉','鸡肉 土豆 胡萝卜 咖喱块 米饭','备好熟米饭，先炒鸡肉，再加蔬菜炖熟，最后化开咖喱块。'],
    ['回锅肉',40,'咸香 辣 猪肉','五花肉 蒜苗 豆瓣酱','先煮熟五花肉，稍凉切片，回锅煸香后加蒜苗。'],
    ['营养炖鸡',70,'汤 清淡 鸡肉','鸡肉 香菇 生姜','先炖鸡和姜，留出时间让鸡肉熟透，最后调味。'],
    ['青椒肉丝',20,'咸香 猪肉','青椒 猪肉','肉丝先炒熟盛起，青椒断生后合炒。'],
    ['猪肚炖鸡',95,'汤 清淡 猪肉 鸡肉','猪肚 鸡肉 生姜','用处理好的猪肚先炖，再下鸡肉煮透。'],
    ['鹌鹑蛋红烧肉',70,'浓郁 猪肉','五花肉 鹌鹑蛋 生姜','先炖肉，收汁前加剥好的熟鹌鹑蛋。'],
    ['糖醋排骨',55,'酸甜 猪肉','排骨 糖 醋','排骨先煮熟，裹上糖醋汁再收浓。'],
    ['营养炖排骨',75,'汤 清淡 猪肉','排骨 白萝卜 生姜','排骨先炖，白萝卜后下。'],
    ['糖醋里脊',35,'酸甜 猪肉','猪里脊 淀粉 糖 醋','里脊切条裹粉，炸熟后临上桌挂汁。'],
    ['土豆炖牛肉',90,'浓郁 牛肉','土豆 牛肉 生姜','先把牛肉炖软，最后再下土豆。'],
    ['肉末茄子',25,'咸香 猪肉','茄子 猪肉 蒜','茄子先蒸软，肉末炒熟后合烧。'],
    ['虾仁蒸蛋',18,'清淡 鲜香 海鲜','虾仁 鸡蛋','蛋液加温水过筛，放虾仁，蒸到蛋液凝固、虾仁熟透。'],
    ['可乐鸡翅',30,'甜口 鸡肉','鸡翅 可乐 生姜','先煎鸡翅两面，加可乐焖熟，开盖收汁。'],
    ['番茄牛腩',95,'酸香 汤 牛肉','番茄 牛腩 生姜','一半番茄炒出汁炖牛腩，另一半最后下。'],
    ['香菇滑鸡',28,'鲜香 鸡肉','鸡肉 香菇 生姜','鸡肉切小块，和香菇铺平蒸透。'],
    ['红烧猪蹄',105,'浓郁 猪肉','猪蹄 生姜 冰糖','先把猪蹄焯水，再慢炖到软糯。'],
    ['番茄炒蛋',12,'酸甜 清淡 蛋类','番茄 鸡蛋','鸡蛋先炒熟盛起，番茄炒出汁后再合锅。'],
    ['番茄滑肉',25,'酸香 汤 猪肉','番茄 猪肉 淀粉','番茄先熬出汤，肉片薄裹淀粉后分散下锅煮熟。'],
    ['肉末蒸蛋',22,'清淡 猪肉','猪肉 鸡蛋','肉末炒熟，铺入蛋液里蒸至完全凝固。'],
    ['凉拌牛肉',15,'清爽 咸香 牛肉','熟牛肉 黄瓜 蒜','用已熟的牛肉切薄片，黄瓜切丝，临吃再拌。']
  ]
  const trim = x => String(x || '').trim()
  const norm = x => trim(x).replace(/西红柿|蕃茄/g,'番茄').replace(/洋芋|马铃薯/g,'土豆').replace(/大蒜/g,'蒜')
  const unique = a => Array.from(new Set(a.filter(Boolean)))
  const split = x => unique((Array.isArray(x) ? x : trim(x).split(/[、，,\s；;。/]+/)).map(v => norm(typeof v === 'string' ? v : v && v.name)))
  const demo = rows.map(r => ({name:r[0],cuisine:r[2].includes('主食')?'staple':'home'}))
  const excluded = /(?:吃不了|吃不得|不能吃|不可以吃|不适合吃|不想吃|不爱吃|不喜欢吃?|不要吃|别吃|忌口|忌吃|不吃|不加|不放|别放|不要放|不能放|避开|不要|不碰|免|忌|不(?=辣|甜|酸))/
  const parts = s=>trim(s).replace(/(?:以及|和|跟|还有|或)/g,'、').split(/[、，,；;。\s]+/).map(x=>norm(x).replace(/^(?:任何|所有|含有|含|一点|带有|带)/,'').replace(/(?:做的菜|的菜|类食物|类|的|了|吧|呀|哦|啊|呢|都行|谢谢|也不行)+$/,'')).filter(Boolean)
  function banNames(text){
    const plain=norm(text).replace(/^(?:一二|布布|我俩|我们|我|对方)?(?:都|也)?/,'')
    const cleaned=plain.replace(new RegExp(excluded.source,'g'),'、')
    return parts(cleaned).map(x=>({'虾仁':'虾','大虾':'虾','海产品':'海鲜','海货':'海鲜','辣椒':'辣','辛辣':'辣','荤菜':'肉','荤':'肉','肉类':'肉','猪':'猪肉','牛':'牛肉'}[x]||x))
  }
  function restrictions(text){
    const bans=[]
    const valid=[]
    for(const chunk of norm(text).split(/[，,。；;！!？?]/)){
      const m=excluded.exec(chunk)
      if(!m){valid.push(chunk);continue}
      valid.push(chunk.slice(0,m.index))
      bans.push(...banNames(chunk.slice(m.index)))
    }
    return {bans,positive:valid.join('、')}
  }
  function extendStock(first, second) {
    const items=new Map()
    for(const raw of [...food.list(first),...food.list(second)]){
      const key=food.key(raw)
      if(!items.has(key)||food.parse(raw).amount!==null)items.set(key,food.line(raw))
    }
    return [...items.values()].join('、')
  }
  // 临时合并，不覆盖手填条件。手动指定克数时采用当次实际数量，避免重复累加。
  function withFridge(form,items){
    const usable=items.filter(r=>!r.expired)
    const stock=food.totals(form.have)
    // 今天的“家里有”只提供名称，不能抵消过期标记。明确手填新余量才视为另一批。
    for(const item of items){
      const old=stock.get(item.name)
      if(item.expired && old && old.amount===null)stock.delete(item.name)
    }
    const soon=[]
    for(const item of usable){
      const parsed=food.parse(item)
      const old=stock.get(parsed.name)
      if(old && old.amount!==null)continue
      stock.set(parsed.name,parsed)
      if(item.soon)soon.push(parsed.name)
    }
    const have=Array.from(stock.values()).map(r=>r.amount===null?r.name:r.name+' '+r.amount+r.unit)
    return {...form,have,soon}
  }
  function convert(item) {
    const name = trim(item.name), m = rows.find(r => r[0] === name)
    const got = unique(food.list(item.ingredients).map(food.key))
    const ingredients = got.length ? got : m ? split(m[3]) : []
    const tags = norm(m ? m[2] : '')
    const minutes = Number(item.minutes) > 0 ? Math.ceil(Number(item.minutes)) : m ? m[1] : 0
    const words = norm([name,tags,ingredients.join(' ')].join(' '))
    return { raw:got.length?item.ingredients:ingredients, id:item._id, likes:Number(item.likes)||0, recent:item.recently===true,
      name, ingredients, tags, words, minutes, staple:item.cuisine==='staple'||tags.includes('主食'),
      note:m ? m[4] : '按自家菜谱操作，先核对原料和用时。', estimated:!got.length, unknown:!ingredients.length }
  }
  const groups = {肉:'肉|鸡翅|鸡腿|牛腩|排骨|里脊|猪|虾|鱼|饺子|肠|鸭|羊|海鲜',海鲜:'虾|蟹|海鲜|贝|鱼|蚝|鱿',虾:'虾',猪肉:'猪|肉末|肉丝|肉馅|排骨|里脊|五花|滑肉',牛肉:'牛',鸡肉:'鸡肉|鸡翅|鸡腿|鸡胸|鸡丁|炖鸡|滑鸡',鸡蛋:'鸡蛋|蛋液|蒸蛋|炒蛋|蛋黄|蛋清',辣:'辣|青椒|豆瓣|咖喱|花椒|剁椒|麻婆',糖:'糖|甜|可乐',甜:'甜|糖|可乐',奶:'奶|乳|芝士|黄油',花生:'花生|落花生',蛋:'蛋'}
  function hit(d,t) {
    return Object.prototype.hasOwnProperty.call(groups,t) ? new RegExp(groups[t]).test(d.words) : d.words.includes(t)
  }
  function wanted(d,t) {
    // 未知馅料不作为满足肉类愿望的依据，明确避肉时仍保守排除。
    if (t==='肉' && d.name==='饺子' && !/肉|猪|牛|羊|虾|鸡丁|鸡胸/.test(d.ingredients.join(' '))) return false
    return hit(d,t)
  }
  function terms(s, menu) {
    let t=norm(s).replace(/想吃点?|都行|随便|吃点|来点|一点|最好|今天|今晚|点儿|一点儿|的|口味|偏/g,'')
    if (!t) return []
    const exact=menu.filter(d=>t.includes(d.name)).map(d=>d.name)
    exact.forEach(name=>{t=t.replace(name,'')})
    const words=unique(['清淡','清爽','酸甜','咸香','浓郁','鲜香','鸡蛋','甜','酸','辣','肉','汤','主食','海鲜','牛肉','猪肉','鸡肉','下饭','素菜','虾','鸡翅','排骨','蒸蛋'].concat(...menu.map(d=>d.ingredients))).sort((a,b)=>b.length-a.length)
    for(const w of words) if(t.includes(w)){exact.push(w==='下饭'?'咸香':w);t=t.split(w).join('')}
    return unique(exact.concat(split(t.replace(/[和或也要都一个些吧呀啊]/g,''))))
  }
  function plan(menu,input,ranking) {
    const a=input||{}, stock=food.totals(a.have), pantry=[...stock.keys()], skip=split(a.skip), limit=Number(a.time)||0, count=Number(a.count)===1?1:2
    if(/过敏|严重忌口|乳糜泻|不耐受|过敏原/.test([a.a,a.b,a.avoid,a.have].join(''))) return {error:'有过敏风险，先暂停配餐。请核对完整配方、包装过敏原和交叉接触情况，仅凭菜名无法判断。'}
    if([a.a,a.b,a.avoid].some(s=>/(?:吃不了|不能吃|吃不得|忌口|不吃|别放|不要放|不能放)\s*$/.test(trim(s))))return {error:'请把要避开的具体食材填到「共同避开」，我再配餐。'}
    const parsedWishes=[a.a,a.b].map(restrictions)
    const avoid=banNames(a.avoid).concat(...parsedWishes.map(w=>w.bans))
    const clean=parsedWishes.map(w=>w.positive)
    if(/纯素|素食|吃素|素菜/.test([a.a,a.b,a.avoid].join(''))) return {error:'菜单没有标明素食类别，请先确认汤底、调料和蛋奶要求，再按核对过的菜谱选菜。'}
    const known=unique(avoid.map(w=>w.replace(/^不辣$/,'辣').replace(/的$/,'')))
    if(known.some(w=>/吃不了|不能吃|忌口|都不|不行|过敏|不耐|不碰|不要吃|这个|那个|这道|那道/.test(w)))return {error:'有未明确的限制，请在「共同避开」填写具体食材。'}
    if(known.some(w=>/^(荤|荤菜|所有肉|肉类)$/.test(w)))known.push('肉')
    const seen=new Set()
    const all=(menu||[]).map(v=>typeof v==='string'?{name:v}:v).filter(d=>d&&trim(d.name)&&d.isActive!==false&&(!d.cuisine||['home','staple'].includes(d.cuisine))).map(convert).filter(d=>!seen.has(d.name)&&seen.add(d.name))
    if(!all.length)return {error:'暂时没有可推荐的家常菜或主食，请检查在售菜单、评分或同步状态。'}
    const wishes=clean.map(s=>terms(s,all))
    let pool=all.filter(d=>(!a.fresh||!d.recent)&&!skip.includes(norm(d.name))&&(!known.length||(!d.unknown&&d.name!=='饺子'&&!known.some(t=>hit(d,t))))&&(!limit||(d.minutes&&d.minutes<=limit)))
    // 大菜单先按当前目标挑选候选，避免在手机上构造十几万组组合。
    if(pool.length>72) {
      const priority=d=>(a.lock===d.name?10000:0)+wishes.filter(w=>w.some(t=>wanted(d,t))).length*100+
        d.ingredients.filter(t=>pantry.includes(t)).length*6 + d.likes*4 - (d.recent?10:0) - d.minutes*0.03
      if(a.only)pool=pool.filter(d=>!d.unknown&&d.ingredients.every(t=>pantry.includes(t)))
      const fast=pool.slice().sort((x,y)=>x.minutes-y.minutes).slice(0,10)
      pool=unique(pool.sort((x,y)=>priority(y)-priority(x)).slice(0,62).concat(fast))
    }
    let choices=[]
    for(let i=0;i<pool.length;i++){
      for(let j=count===1?i:i+1;j<(count===1?i+1:pool.length);j++){
        const dishes=i===j?[pool[i]]:[pool[i],pool[j]]
        if(a.lock&&!dishes.some(d=>d.name===a.lock))continue
        if(dishes.length>1&&dishes.every(d=>d.staple))continue
        const minutes=dishes.every(d=>d.minutes)?dishes.reduce((s,d)=>s+d.minutes,0):0
        if(limit&&(!minutes||minutes>limit))continue
        const matches=wishes.map(w=>w.filter(t=>dishes.some(d=>wanted(d,t))))

        const {have,buy,short,verify}=food.balance(food.totals([].concat(...dishes.map(d=>d.raw))),stock)
        const same=dishes.length===2&&dishes[0].ingredients.some(x=>dishes[1].ingredients.includes(x))
        let score=matches.reduce((s,m,k)=>s+(m.length?55+16*m.length/wishes[k].length:0),0)+have.length*9+short.length*6-buy.length*2-(minutes||120)*0.06
        score+=dishes.reduce((n,d)=>n+(d.likes===2?12:d.likes*4)-(d.recent?7:0),0)
        const priority=(a.soon||[]).filter(name=>have.includes(name)||short.some(g=>g.name===name))
        score+=Math.min(priority.length,3)*5
        if(same)score-=4
        if(dishes.some(d=>d.unknown))score-=12
        if(dishes.some(d=>d.tags.includes('清淡')))score+=2
        if(a.only&&(buy.length||dishes.some(d=>d.unknown)))continue
        if(ranking){
          const adjustment=ranking(dishes)
          if(adjustment===null)continue
          score+=adjustment
        }
        choices.push({dishes,have,buy,short,verify,minutes,matches,known,score,priority,pantry,unmatched:wishes.map((w,k)=>w.filter(t=>!matches[k].includes(t)))})
      }
    }
    if(!choices.length && limit && all.some(d=>!d.minutes))return {error:'在当前限制下没有合适的搭配。部分菜还没填用时，可以到「管理」补充分钟数或选「不限」。'}
    if(!choices.length)return {error:a.lock?'保留这道菜后没有合适的新搭配。可以取消保留，或增加做饭时间。':'当前条件凑不齐'+count+'道菜。可以少做一道、放宽时间或补充食材，忌口会继续保留。'}
    choices.sort((a,b)=>b.score-a.score)
    const best=choices[0],sorted=choices.filter(x=>x.matches.every((m,k)=>!best.matches[k].length||m.length))
    const pinned=a.selection&&sorted.find(x=>x.dishes.map(d=>d.name).sort().join('|')===a.selection)
    const result=pinned||sorted[(Number(a.round)||0)%sorted.length]
    result.buyLabel=result.buy.map(name=>{
      const gap=result.short.find(g=>g.name===name)
      return gap?name+'（还差 '+gap.amount+gap.unit+'）':name
    }).join('、')||'未发现缺项'
    result.position=sorted.indexOf(result)
    result.total=sorted.length
    result.dishes.sort((x,y)=>y.minutes-x.minutes)
    result.reason=result.matches.map((m,k)=>(k?'布布':'一二')+(m.length?'想吃的「'+m.join('、')+'」有了':result.unmatched[k].length?'的心愿这次没配上':'这顿随意')).join('，')+'。'
    result.missed=unique([].concat(...result.unmatched)).join('、')
    result.signals=result.dishes.map(d=>[d.name,d.likes===2?'两人都收藏或好评':d.likes?'有人收藏或好评':'',d.recent?'近 7 天点过':''])
      .filter(parts=>parts[1]||parts[2]).map(parts=>parts.filter(Boolean).join(' · ')).join('。')
    result.notice=(result.priority.length?"临期优先 · "+result.priority.join("、")+"。请先核对保存情况。":"")+(result.verify.length?'请核对用量或单位：'+result.verify.join('、')+'。':'')+(known.length?'已按关键词避开「'+known.join('、')+'」，仍需核对调料和完整配方。':'')+(result.dishes.some(d=>d.unknown)?'有菜品缺少原料，清单不完整。':'')+(result.dishes.some(d=>d.estimated)?'部分主料按家常做法估算。':'')+'用时按依次做菜估算，不含另煮米饭。'
    return result
  }
  function copyText(p) {
    if(p.error)return p.error
    return ['咱俩这顿吃 '+p.dishes.map(d=>d.name).join(' + '),p.reason,p.missed?'没配上：'+p.missed:'','家里有：'+(p.have.join('、')||'未匹配到'),'还要确认：'+(p.buyLabel),...p.dishes.map((d,i)=>(i+1)+'. '+d.name+' · '+d.note),p.notice].filter(Boolean).join('\n')
  }
  // 同一桌的 follow-up 只更新提到的字段，不写本机存储。
  function turn(old, result, message, speaker='a') {
    const msg=norm(message).replace(/(虾仁?|牛肉|猪肉|鸡蛋|花生|鸡肉|海鲜|辣椒?|鱼|奶)(我|布布|一二)?(吃不了|吃不得|不能吃|不吃)(?=$|[，,。；！ ])/g,'$2$3$1').replace(/(换|保留)第([一二12])道(菜)?(?:换个|换成|要)?(不辣|不要辣)/g,'$1第$2道，$4').replace(/不想吃辣/g,'不吃辣').replace(/想吃点/g,'想吃').replace(/三十分钟/g,'30分钟').replace(/四十分钟/g,'40分钟').replace(/二十分钟/g,'20分钟').replace(/半小时/g,'30分钟').replace(/一个小时|一小时/g,'60分钟')
    const next=Object.assign({},old,{round:0,selection:'',skip:split(old.skip)})
    let changed=false
    const error=t=>({error:t})
    if(/过敏|乳糜泻|不耐受|严重忌口/.test(msg))return error('涉及过敏，请暂停配餐，核对完整配料表和交叉接触风险。')
    if(/下单|提交|买下|确认订单/.test(msg))return error('这里只商量菜单。请到「菜单」选菜，在「点单」页确认。')
    const change=msg.match(/(?:换掉?|换个|保留|留下?|锁定)(?:第)?([一二12])(?:道|个)?/)
    const held=result&&!result.error&&result.dishes
    if(change){
      const n='一1'.includes(change[1])?0:1
      if(!held||!held[n])return error('这桌没有这道菜，先配好菜单再换吧。')
      if(change[0].startsWith('换')){
        if(next.lock===held[n].name)return error('这道菜已保留，先取消保留再换吧。')
        next.skip=unique(next.skip.concat(held[n].name))
        next.lock=held[1-n]?held[1-n].name:''
      }else { next.lock=held[n].name; next.selection=held.map(d=>d.name).sort().join('|') }
      changed=true
    } else if(/换一?组|换一?桌|换个搭配|再来一组/.test(msg)){
      next.round=Number((result&&result.position)||old.round||0)+1
      changed=true
    }
    if(/取消保留|都能换/.test(msg)){next.lock='';next.skip=[];changed=true}
    if(/不重[样复]|最近.*(?:别|不要|避开|不吃)|避开最近|最近吃过的就别/.test(msg)){next.fresh=true;changed=true}
    if(/可以重复|允许重复/.test(msg)){next.fresh=false;changed=true}
    if(/只用家里|不买菜|不出门|不想出门|不想买菜|只用现有|只用冰箱/.test(msg)){next.only=true;changed=true}
    if(/可以买|允许买|能买菜/.test(msg)){next.only=false;changed=true}
    if(/不限时|时间不限/.test(msg)){next.time=0;changed=true}
    const t=msg.match(/(\d{1,3})\s*(?:分钟|分内)/)
    if(t&&Number(t[1])){next.time=Number(t[1]);changed=true}
    const c=msg.match(/(?:做|只要|只吃|改成|就吃|配)([一二两12])道/)
    if(c){next.count='一1'.includes(c[1])?1:2;changed=true}
    const parsed=msg.replace(/(?:近\s*7\s*天|最近)不重复/g,'').replace(/(?:最近|近7天)[^，。；,]*?(?:别推荐了?|不要了?|别吃了?|别再做了?)/g,'')
      .replace(/不想出门买菜|不想买菜|不想出门|不想重复|不买菜|不出门|不重样|不限时|时间不限|只用家里的?|只用冰箱里的?|只用现有主料/g,'，')
      .replace(/(?:今天|今晚|晚餐|午餐|中午|晚上|帮我配一桌|帮我们配一桌|配一桌|帮我配餐)/g,'，')
      .replace(/\d+\s*(?:分钟|分内)(?:内|以内)?(?:做完|做好|吃上)?/g,'，')
      .replace(/(换|保留|留下?|锁定)(?:第)?[一二12](?:道|个)菜?/g,'，')
      .replace(/(?:做|只要|只吃|改成|就吃|配)[一二两12]道菜?/g,'，')
      .replace(/(一二|布布|我|对方|我们|家里|冰箱里?)(?=(?:也|都)?(?:想|吃不了|吃不得|不|要吃|爱吃|还有|只有|有|剩|不能|忌))/g,'，$1')
      .replace(/(?:但是|但|不过|同时|而且|还有人)/g,'，')
    let mode='', uncertain=false
    for(let seg of parsed.split(/[，。,；;！!？?\n]+/)){
      seg=seg.trim()
      if(!seg)continue
      const neg=excluded.exec(seg)
      if(neg){
        const bans=banNames(seg.slice(neg.index))
        if(!bans.length)uncertain=true
        next.avoid=unique(split(next.avoid).concat(bans)).join('、')
        changed=true;mode='avoid'
        seg=seg.slice(0,neg.index).trim()
        if(!seg||/^(?:一二|布布|我|我们|对方)(?:也|都)?$/.test(seg))continue
      }
      let m=seg.match(/^(?:厨房|冰箱里?|家里|手边)?(还有|有|剩下|剩|只有|刚买了)(.+)$/)
      if(m){
        next.have=extendStock(m[1]==='只有'?'':next.have,m[2].replace(/和|以及/g,'、'))
        changed=true;mode='stock';continue
      }
      m=seg.match(/^(一二|我|布布|对方)?(?:也|都)?(?:想吃|爱吃|要吃|想喝|想来点|想要|想)(.+)$/)
      if(m){
        const side=m[1]==='布布'?'b':m[1]==='一二'?'a':m[1]==='对方'?(speaker==='b'?'a':'b'):speaker
        next[side]=m[2];changed=true;mode='';continue
      }
      if(/^(?:别|不能|不可以|不要|不要再|忌|拒绝)/.test(seg)||/吃不|碰不得|不耐受/.test(seg)){uncertain=true;continue}
      if(/^(?:谢谢|帮|请|只|随便|配|做|给|换|再来|时间|可以|尽量|不要重复|不重复|清淡一点|开饭|吃什么|都行|就这些)/.test(seg)){mode='';continue}
      if(mode==='stock')next.have=extendStock(next.have,seg.replace(/和|以及/g,'、'))
      if(mode==='avoid')next.avoid=unique(split(next.avoid).concat(banNames(seg))).join('、')
    }
    if(uncertain)return {error:'这句里有没听清的限制。请在「共同避开」填写具体食材后重新配餐。',blocked:true}
    if(!changed)return error('可以说「一二想吃酸甜，布布想吃肉，家里有番茄、鸡蛋，40分钟」或「换第二道」。')
    return {next}
  }
  return {plan,demo,copyText,turn,norm,split,extendStock,withFridge,food}
})

// 微信小程序与云函数各自打包。两份解析器必须保持字节一致，见 core-102.test.cjs。
(function(root, make) {
  if(typeof module !== 'undefined' && module.exports)module.exports=make()
  else root.KitchenFood=make()
})(this,function(){
  'use strict'
  const trim=x=>x == null ? '' : String(x).trim()
  const units={g:['克',1],克:['克',1],kg:['克',1000],千克:['克',1000],公斤:['克',1000],斤:['克',500],两:['克',50],
    ml:['毫升',1],毫升:['毫升',1],l:['毫升',1000],升:['毫升',1000]}
  const aliases={西红柿:'番茄',蕃茄:'番茄',马铃薯:'土豆',洋芋:'土豆',大蒜:'蒜'}
  const quantity=/^(.+?)\s*[：:×x(（]?\s*(\d+(?:\.\d+)?)\s*(千克|公斤|克|kg|g|毫升|升|ml|l|斤|两|个|枚|颗|粒|根|只|块|条|份|棵|把|瓣|片|盒|瓶|袋|包|罐|勺|杯|碗|张|段|朵|支|头)\s*[)）]?$/i
  function parse(raw){
    const obj=raw && typeof raw==='object'?raw:{name:raw}
    let name=trim(obj.name)
    const unit=trim(obj.unit)
    const parts=[...new Set([obj.quantity,obj.amount].map(trim).filter(Boolean))]
    let detail=parts.map(p=>unit&&!p.endsWith(unit)?p+' '+unit:p).join(' / ')
    const match=(detail?name+' '+detail:name).match(quantity)
    let amount=null,base=''
    if(match && parts.length<=1){
      name=match[1].trim()
      const u=match[3].toLowerCase()
      const conversion=units[u]||[u,1]
      amount=Number(match[2])*conversion[1]
      base=conversion[0]
      detail=match[2]+' '+match[3]
    }else if(!detail && /\s+(少许|适量|若干)$/.test(name)){
      detail=name.split(/\s+/).pop()
      name=name.slice(0,-detail.length).trim()
    }
    if(Object.prototype.hasOwnProperty.call(aliases,name))name=aliases[name]
    return {name,detail,amount,unit:base}
  }
  const key=x=>parse(x).name
  const line=x=>typeof x==='string'?x:[parse(x).name,parse(x).detail].filter(Boolean).join(' ')
  function list(text){
    if(Array.isArray(text))return text
    return trim(text).replace(/\s+(?=\d+(?:\.\d+)?\s*(?:千克|公斤|克|kg|g|毫升|升|ml|l|斤|两|个|枚|颗|粒|根|只|块|条|份|棵|把|瓣|片|盒|瓶|袋|包|罐|勺|杯|碗|张|段|朵|支|头))/ig,'')
      .replace(/(\d)\s+(?=[a-zA-Z克斤两千公毫升个枚颗粒根只块条份棵把瓣片盒瓶袋包罐勺杯碗张段朵支头])/g,'$1')
      .split(/[、，,\s；;。/]+/).filter(Boolean)
  }
  function totals(items){
    const map=new Map()
    for(const raw of list(items)){
      const t=parse(raw)
      if(!t.name)continue
      const prev=map.get(t.name)
      if(!prev)map.set(t.name,t)
      else if(t.amount!==null && prev.amount!==null && prev.unit===t.unit)prev.amount+=t.amount
      else prev.amount=null
    }
    return map
  }
  // 名称匹配与数量是否足够分开。不可换算的单位不会被当作足量。
  function balance(needs,stock){
    const have=[],buy=[],short=[],verify=[]
    for(const [name,item] of needs){
      const got=stock.get(name)
      if(!got){buy.push(name);continue}
      if(got.amount!==null && item.amount!==null){
        if(got.unit!==item.unit){verify.push(name);buy.push(name);continue}
        const missing=Math.round((item.amount-got.amount)*1000)/1000
        if(missing>0){short.push({name,amount:missing,unit:item.unit});buy.push(name);continue}
      }else if(got.amount!==null||item.amount!==null)verify.push(name)
      have.push(name)
    }
    return {have,buy,short,verify}
  }
  return {parse,key,line,list,totals,balance}
})

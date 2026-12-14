const test=require('node:test')
const assert=require('node:assert/strict')
const {kitchen,day}=require('./phones.cjs')
test('本周概览去重已确认餐次、区分草稿，两人点同一道只算一种菜',async()=>{
 const {a,b}=await kitchen()
 const dishId=a.app.getStorageSync('dishes')[0]._id
 const add=(user,mealType)=>user.app.coupleAction('appendOrderDish',{date:day(),mealType,dishId})
 for(const who of [a,b]){
   const dinner=await add(who,'dinner')
   await who.app.coupleAction('confirmOrder',{orderId:dinner.data._id})
 }
 await add(b,'breakfast')
 const week=b.page('weekly')
 await week.loadWeekOrders()
 assert.equal(week.data.mealCount,1)
 assert.equal(week.data.variety,1)
 assert.equal(week.data.draftCount,1)
})

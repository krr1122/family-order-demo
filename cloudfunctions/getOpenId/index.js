// 【本文件说明】
// // 云函数：取用户 openid（区分是谁点的单）。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

exports.main = async (event, context) => {
  const wxContext = cloud.getWXContext()
  return {
    openId: wxContext.OPENID
  }
}

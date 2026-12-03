// Adapt the small subset of query API the UI uses; permissions are enforced in coupleHub.
function range(key, value) {
  var result = {}
  result[key] = value
  Object.defineProperty(result, 'and', { enumerable: false, value: function (other) {
    return Object.assign({}, result, other)
  } })
  return result
}
function kitchenDb(call) {
  function collection(name) {
    function chain(query) {
      function extend(patch) { return chain(Object.assign({}, query, patch)) }
      function send(op, data) { return call('data', Object.assign({}, query, { op: op, data: data })) }
      return {
        where: function (where) { return extend({ where: where }) },
        orderBy: function (field, direction) { return extend({ sort: { field: field, direction: direction } }) },
        limit: function (limit) { return extend({ limit: limit }) },
        skip: function (skip) { return extend({ skip: skip }) },
        get: function () { return send('get') },
        doc: function (id) { return extend({ id: id }) },
        add: function (request) { return send('add', request.data) },
        set: function (request) { return send('set', request.data) },
        update: function (request) { return send('update', request.data) },
        remove: function () { return send('remove') }
      }
    }
    return chain({ collection: name })
  }
  return { collection: collection, command: {
    gte: function (v) { return range('gte', v) },
    lte: function (v) { return range('lte', v) }
  } }
}
module.exports = kitchenDb

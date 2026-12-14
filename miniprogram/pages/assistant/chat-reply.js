const LANGUAGES = {
  js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript',
  py: 'Python', python: 'Python', c: 'C', cpp: 'C++', 'c++': 'C++',
  java: 'Java', sh: 'Shell', bash: 'Shell', json: 'JSON'
}

const NUMBERED_LANGUAGES = /^[ \t]*\d+[.、)][ \t]*(Python|JavaScript|Java|C\+\+|C)[ \t]*[:：]?[ \t]*\r?$/gm
const CODE_SHAPES = {
  python: /^(?:[ \t]|from |import |def |class |print\(|[\w.]+\s*=).+/,
  javascript: /^(?:(?:const|let|var|function|class|import|export)\s|console\.).*(?:[;{}]|\))$/,
  java: /^(?:import |(?:public\s+)?class\s)[\s\S]*\}$/,
  c: /^(?:#include\s|int\s+main\()[\s\S]*\}$/,
  'c++': /^(?:#include\s|int\s+main\()[\s\S]*\}$/
}

function makeCode(language, text) {
  const key = language.toLowerCase()
  const label = Object.prototype.hasOwnProperty.call(LANGUAGES, key) ? LANGUAGES[key] : language
  return { kind: 'code', language: label || '代码', text }
}

function addPlainParts(source, parts) {
  const headings = [...source.matchAll(NUMBERED_LANGUAGES)]
  function addText(text) {
    if (text.trim()) parts.push({ kind: 'text', text: text.trim() })
  }
  let start = 0
  for (const [index, heading] of headings.entries()) {
    const language = heading[1]
    const end = headings[index + 1]?.index ?? source.length
    const text = source.slice(heading.index + heading[0].length, end).replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, '')
    const shape = CODE_SHAPES[language.toLowerCase()]
    const lines = text.trim().split(/\r?\n/)
    const valid = language.toLowerCase() === 'python' || language.toLowerCase() === 'javascript'
      ? lines.every(line => !line.trim() || shape.test(line))
      : shape.test(text.trim())
    if (!text.trim() || !valid) continue
    addText(source.slice(start, heading.index))
    parts.push(makeCode(language, text))
    start = end
  }
  addText(source.slice(start))
}

function displayReply(text) {
  const parts = []
  const lines = text.split('\n')
  let start = 0
  for (let index = 0; index < lines.length; index++) {
    const opening = /^ {0,3}(\x60{3,}|~{3,})[ \t]*([\w+#.-]{0,24})[ \t]*\r?$/.exec(lines[index])
    if (!opening) continue
    const fence = new RegExp('^ {0,3}' + opening[1] + opening[1][0] + '*[ \\t]*\\r?$')
    let end = index + 1
    while (end < lines.length && !fence.test(lines[end])) end++
    if (end === lines.length) break
    addPlainParts(lines.slice(start, index).join('\n'), parts)
    parts.push(makeCode(opening[2], lines.slice(index + 1, end).join('\n').replace(/\r$/, '')))
    index = end
    start = end + 1
  }
  addPlainParts(lines.slice(start).join('\n'), parts)

  // 只折叠连续放在结尾的示例，正文和后续说明始终可见。
  let firstExample = parts.length
  while (firstExample > 0 && parts[firstExample - 1].kind === 'code') firstExample--
  const examples = parts.length - firstExample
  const moreCodeCount = examples >= 3 ? examples - 1 : 0
  return {
    parts: parts.map((part, index) => ({ ...part, index, folded: !!moreCodeCount && index > firstExample })),
    moreCodeCount,
    codeExpanded: false
  }
}

module.exports = { displayReply }

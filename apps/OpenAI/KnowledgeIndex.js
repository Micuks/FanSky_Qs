import fs from 'node:fs/promises'
import path from 'node:path'

const caches = new Map()
const clean = value => String(value || '').replace(/\$\{[^}]*\}/g, '<参数>').slice(0, 3000)
const allowed = (permission, e) => !permission || e.isMaster ||
    (permission === 'owner' && e.member?.is_owner) ||
    (permission === 'admin' && (e.member?.is_admin || e.member?.is_owner))

// Inspect registered metadata only. Never invoke a command, init hook or help renderer.
export function registryEntries(rows, e = {}) {
    const result = []
    for (const row of rows) {
        const plugin = row.plugin || row
        const key = row.key || ''
        if (!/^[\w-]+(?:\/[\w.\-/]+)?$/.test(key) || !String(plugin.event || 'message').startsWith('message')) continue
        for (const rule of plugin.rule || []) {
            if (!allowed(rule.permission, e) || (rule.event && !String(rule.event).startsWith('message'))) continue
            const reg = rule.reg instanceof RegExp ? rule.reg.source : String(rule.reg || '')
            if (!reg || reg === '.*' || reg === '^.*$' || reg.length > 1800) continue
            const fn = plugin[rule.fnc]
            const body = typeof fn === 'function' ? Function.prototype.toString.call(fn) : ''
            if (!e.isMaster && /if\s*\(\s*!\s*(?:this\.)?e\.isMaster\s*\)/.test(body.slice(0, 600))) continue
            const hints = [...body.matchAll(/(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)]
                .map(m => m[2]).filter(s => /[\u4e00-\u9fff]/.test(s) && s.length < 700 && !/secret|password|Bearer|sk-[a-z0-9]|https?:|logger/i.test(s))
                .map(clean).slice(0, 12).join('\n')
            result.push({plugin: key.split('/')[0], source: `运行时 ${key} / ${row.name || plugin.name} / ${rule.fnc}`,
                title: clean(`${row.name || plugin.name} ${plugin.dsc || ''} ${rule.describe || ''}`),
                text: `已注册命令匹配式（不是可直接照抄的命令）：${reg}\n条件触发时可能返回的提示（未执行，不是当前状态）：\n${hints}`, reg, fnc: rule.fnc})
        }
    }
    return result
}

export async function activeEntries(e, options = {}) {
    if (options.entries) return options.entries
    if (!globalThis.Bot?.makeLog) return [] // Offline callers must supply a registry snapshot.
    try {
        const loader = (await import('../../../../lib/plugins/loader.js')).default
        const rows = loader.priority.filter(row => loader.checkDisable({e, name: row.name}) && loader.filtEvent(e, row.plugin))
        return registryEntries(rows, e)
    } catch {
        globalThis.logger?.warn?.('[FanSky_Qs][knowledge] active command registry unavailable')
        return []
    }
}

export async function writeKnowledgeSnapshot() {
    const loader = (await import('../../../../lib/plugins/loader.js')).default
    const entries = registryEntries(loader.priority)
    const target = path.join(process.cwd(), 'data/FanSky/knowledge-registry.json')
    await fs.mkdir(path.dirname(target), {recursive: true})
    await fs.writeFile(`${target}.tmp`, JSON.stringify({createdAt: new Date().toISOString(), entries}, null, 2))
    await fs.rename(`${target}.tmp`, target)
    globalThis.logger?.info?.(`[FanSky_Qs][knowledge] plugins=${new Set(entries.map(e => e.plugin)).size} commands=${entries.length}`)
}

export function capabilityCatalog(entries) {
    const groups = new Map()
    for (const entry of entries) {
        if (!groups.has(entry.plugin)) groups.set(entry.plugin, new Set())
        const words = entry.reg.match(/[\u4e00-\u9fff]{2,}/g) || []
        groups.get(entry.plugin).add(entry.title)
        for (const word of words) groups.get(entry.plugin).add(word)
    }
    return [...groups].map(([plugin, descriptions]) => `${plugin}: ${[...descriptions].join('、').slice(0, 1100)}`).join('\n').slice(0, 18000)
}

function words(query) {
    const set = new Set(query.toLowerCase().match(/[a-z0-9]{2,}/g) || [])
    for (const run of query.match(/[\u4e00-\u9fff]+/g) || []) {
        if (run.length > 1) set.add(run)
        for (let i = 0; i < run.length - 1; i++) set.add(run.slice(i, i + 2))
    }
    for (const noise of ['怎么', '如何', '帮我', '一下', '这个', '那个', '查询', '看看', '可以', '能不能']) set.delete(noise)
    return [...set]
}

function matchesGame(entry, game) {
    if (entry.game && entry.game !== 'unknown' && ['gs', 'sr', 'zzz'].includes(game) && entry.game !== game) return false
    const body = entry.title + ' ' + (entry.reg || '') + ' ' + entry.text
    if (game === 'sr' && /圣遗物|原神/.test(body) && !/星铁|星穹|遗器/.test(body)) return false
    if (game === 'gs' && /遗器|星穹|星铁/.test(body) && !/原神|圣遗物/.test(body)) return false
    if (game === 'sr') return !/meta-gs|原神专用/.test(entry.source + entry.title)
    if (game === 'gs') return !/meta-sr|星铁专用/.test(entry.source + entry.title)
    if (game === 'zzz') return !/meta-(gs|sr)|原神专用|星铁专用/.test(entry.source + entry.title)
    return true
}

async function docsFor(root, plugin) {
    const cacheKey = path.join(root, 'plugins', plugin)
    const cached = caches.get(cacheKey)
    if (cached && Date.now() - cached.time < 60000) return cached.docs
    const docs = []
    const visit = async (relative, depth = 0) => {
        if (depth > 3) return
        let children
        try {children = await fs.readdir(path.join(root, relative), {withFileTypes: true})} catch {return}
        for (const child of children) {
            const name = `${relative}/${child.name}`
            if (child.isDirectory() && /^(config|system|defSet|bot|help|resources|default|Help)$/i.test(child.name)) await visit(name, depth + 1)
            if (!child.isFile() || !/^(readme[^/]*\.md|help[^/]*\.(js|yaml|yml|json)|[^/]*help\.(js|yaml|yml))$/i.test(child.name)) continue
            try {
                const stat = await fs.stat(path.join(root, name))
                if (stat.size > 160000) continue
                const source = await fs.readFile(path.join(root, name), 'utf8')
                // Public help only, never config.json, cookies, account data, or executable imports.
                let text = source
                if (name.endsWith('.js')) text = [...source.matchAll(/(?:title|desc|group|text|message)\s*:\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)].map(m => clean(m[2])).join('\n')
                const lines = text.split('\n').filter(line => !/https?:|secret|password|Bearer|sk-[a-z0-9]/i.test(line))
                // Keep each Markdown command row separate, so adjacent game sections cannot bleed together.
                let section = 'unknown'
                for (let i = 0; i < lines.length; i++) {
                    const line = lines[i]
                    const heading = line.match(/^\s*(?:#+\s*)?(原神|星铁|绝区零|其他)[：:]?\s*$/)
                    if (heading) section = ({原神:'gs',星铁:'sr',绝区零:'zzz'})[heading[1]] || 'unknown'
                    if (/^## /.test(line)) section = 'unknown'
                    const row = /^\s*\|/.test(line)
                    if (!row && i % 8) continue
                    const excerpt = row ? line : lines.slice(i, i + 8).filter(l => !/^\s*\|/.test(l)).join('\n').trim()
                    let game = section
                    if (['genshin', 'miao-plugin'].includes(plugin) && row && game === 'unknown') {
                        if (/\|\s*\*/.test(line) || /#星铁/.test(line)) game = 'sr'
                        else if (/\|\s*%/.test(line)) game = 'zzz'
                        else if (/\|\s*#/.test(line)) game = 'gs'
                    }
                    if (excerpt) docs.push({plugin, source: name, game, title: '插件公开帮助（可用功能以运行时命令为准）', text: excerpt.slice(0, 1800)})
                }
            } catch {}
        }
    }
    await visit(`plugins/${plugin}`)
    caches.set(cacheKey, {time: Date.now(), docs})
    return docs
}

// Build examples only for simple literal command grammars, then validate against the original rule.
export function commandExamples(reg, query) {
    let regex
    try {regex = new RegExp(reg)} catch {return []}
    let forms = [reg.replace(/^\^/, '').replace(/\$$/, '')]
    for (let pass = 0; pass < 8 && forms.some(s => /\([^()]+\)\??/.test(s)); pass++) {
        forms = forms.flatMap(form => {
            const match = form.match(/\(([^()]+)\)(\?)?/)
            if (!match) return [form]
            const choices = match[1].split('|')
            if (choices.some(s => !/^[\p{L}\p{N}#*% _-]+$/u.test(s))) return []
            if (match[2]) choices.unshift('')
            const score = s => s && query.includes(s) ? s.length + 10 : s.length ? 0 : 1
            choices.sort((a, b) => score(b) - score(a))
            return choices.slice(0, 4).map(value => form.slice(0, match.index) + value + form.slice(match.index + match[0].length))
        }).slice(0, 160)
    }
    const candidates = forms.flatMap(s => s.split('|')).map(s => s.replace(/^\^/, '').replace(/\$$/, '').replace(/\\s\*/g, '').replace(/\\([#*%])/g, '$1').replace(/\.\+|\.\*/g, '<关键词>'))
        .filter(s => /^[#*%][\p{L}\p{N} _<>-]{1,70}$/u.test(s) && regex.test(s))
    return [...new Set(candidates)].sort((a, b) => {
        const score = s => words(query).reduce((n, word) => n + (s.includes(word) ? word.length : 0), 0)
        return score(b) - score(a) || a.length - b.length
    }).slice(0, 4)
}

export async function searchKnowledge(query, entries, {root = process.cwd(), game = 'unknown', plugins = []} = {}) {
    const tokens = words(query)
    const selected = new Set(plugins.filter(p => entries.some(e => e.plugin === p)))
    const rank = entry => {
        const title = (entry.title + ' ' + (entry.reg || '')).toLowerCase()
        const body = entry.text.toLowerCase()
        const score = tokens.reduce((n, word) => n + (title.includes(word) ? 3 : body.includes(word) ? 1 : 0), 0)
        return score ? score + (selected.has(entry.plugin) ? 2 : 0) : 0
    }
    const ranked = entries.filter(entry => matchesGame(entry, game)).map(entry => ({...entry, score: rank(entry)})).filter(e => e.score > 0).sort((a, b) => b.score - a.score)
    const packages = [...new Set([...selected, ...ranked.slice(0, 10).map(e => e.plugin)])].slice(0, 5)
    const docs = (await Promise.all(packages.map(p => docsFor(root, p)))).flat()
    const evidence = docs.filter(entry => matchesGame(entry, game)).map(entry => ({...entry, score: rank(entry)})).filter(e => e.score > 0).sort((a, b) => b.score - a.score)
    const results = [...ranked.slice(0, 8), ...evidence.slice(0, 4)]
    return results.map(e => {
        // Conditional failure strings are search hints, never evidence of live plugin state.
        const text = e.reg ? `已注册命令匹配式（不是可直接照抄的命令）：${e.reg}\n` + e.text.split('\n').filter(line => !line.startsWith('已注册'))
            .filter(line => /[#*%][\p{L}]/u.test(line) && !/未开启|未获取|失败|错误|无法|当前状态/.test(line)).join('\n') : e.text
        const examples = e.reg ? commandExamples(e.reg, query) : []
        return `[${e.source}]\n${e.title}\n${text}` + (examples.length ? '\n已通过该规则验证的命令示例（尖括号需替换）：' + examples.join('、') : '')
    }).join('\n\n').slice(0, 13000)
}

export function explicitGame(text) {
    const matches = [
        /星铁|星穹|崩铁|遗器|光锥|开拓者/.test(text) && 'sr',
        /绝区零|驱动盘|音擎|绳匠/.test(text) && 'zzz',
        /原神|圣遗物|提瓦特/.test(text) && 'gs'
    ].filter(Boolean)
    return matches.length === 1 ? matches[0] : 'unknown'

}

export async function gameEvidence(query, plan, entries, root = process.cwd()) {
    if (!entries.some(e => e.plugin === 'miao-plugin') || !['gs', 'sr'].includes(plan.game)) return ''
    if (!/面板|评分|权重|圣遗物|遗器|等级|属性/.test(query + ' ' + plan.queries.join(' '))) return ''
    const base = `plugins/miao-plugin/resources/meta-${plan.game}`
    const names = (plan.entities || []).filter(n => /^[\p{L}\p{N}·•._-]{1,35}$/u.test(n) && !n.startsWith('.')).slice(0, 3)
    const parts = []
    const read = async (file, select) => {
        try {
            const code = await fs.readFile(path.join(root, file), 'utf8')
            const result = select ? select(code) : code.slice(0, 5000)
            if (result.trim()) parts.push(`[${file}]\n${result}`)
        } catch {}
    }
    await read('plugins/miao-plugin/resources/character/profile-detail.html', code => code.split('\n').filter(line => /data.level|charWeight|cw\[key\]/.test(line)).join('\n'))
    await read(`${base}/artifact/artis-mark.js`, code => code.split('\n').filter(line => names.includes(line.match(/^\s*(['"]?)(.*?)\1\s*:/)?.[2])).join('\n'))
    for (const name of names) await read(`${base}/character/${name}/artis.js`)
    if (/评分|权重|圣遗物|遗器/.test(query + plan.queries.join(' '))) {
        await read('plugins/miao-plugin/models/artis/ArtisMarkCfg.js', code => code.slice(code.indexOf('  getCfg (profile)'), code.indexOf('    let posMaxMark')))
        parts.push('评分解释边界：显示的权重weight与每单位评分系数mark不同，不能直接拿weight乘属性数值。代码输出是插件评分，并非百分制、伤害提升百分比或配装收益；不要据此声称某属性是刚需。')
        await read('plugins/miao-plugin/models/artis/ArtisMark.js', code => code.slice(code.indexOf('  // 获取位置分数'), code.indexOf('  // 获取最高分的属性')))
    }
    return parts.join('\n\n').slice(0, 8500)
}

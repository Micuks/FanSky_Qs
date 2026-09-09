import test from 'node:test'
import assert from 'node:assert/strict'
import {registryEntries, capabilityCatalog, searchKnowledge, explicitGame, commandExamples} from '../apps/OpenAI/KnowledgeIndex.js'
import {buildConversationContext} from '../apps/OpenAI/ConversationContext.js'
import {parseIntent} from '../apps/OpenAI/IntentResolver.js'

const rows = [
    {key:'music-plugin',plugin:{name:'音乐服务',dsc:'点歌',event:'message',rule:[{reg:/^#点歌(.+)$/,fnc:'song'}],song(){throw new Error('must not execute')}}},
    {key:'Axiu-Plugin',plugin:{name:'终局挑战',dsc:'危战剧诗排行',event:'message',rule:[{reg:/^#(幽境|危战|剧诗)(排名|排行)$/,fnc:'rank'}]}},
    {key:'admin-plugin',plugin:{name:'管理',event:'message',rule:[{reg:/^#删除配置$/,fnc:'remove',permission:'master'}]}},
    {key:'miao-plugin',plugin:{name:'角色面板',event:'message',rule:[{reg:/^#(星铁|原神)?.+(面板|圣遗物|遗器)$/,fnc:'profile'}]}}
]
const entries=registryEntries(rows)
const planner=data=>async()=>JSON.stringify(data)
test('index discovers registered commands without executing handlers and respects permission',()=>{
    assert.equal(entries.length,3)
    assert.equal(registryEntries(rows,{isMaster:true}).length,4)
    assert.match(capabilityCatalog(entries),/music-plugin.*点歌/)
    assert.doesNotMatch(capabilityCatalog(entries),/删除配置/)
})
test('paraphrase retrieval spans music and a different ranking plugin',async()=>{
    const c=await buildConversationContext({},'来首周杰伦的晴天',{entries,root:'/not-real',planner:planner({kind:'capability',game:'other',queries:['点歌 晴天'],plugins:['music-plugin'],entities:[]})})
    assert.match(c.system,/点歌/)
    assert.doesNotMatch(c.system,/meta-gs/)
    const r=await searchKnowledge('幽境危战排名',entries,{root:'/not-real'})
    assert.match(r,/Axiu-Plugin/)
})
test('explicit Star Rail question overrides a mistaken planner and never gets Genshin rules',async()=>{
    const c=await buildConversationContext({},'星铁知更鸟遗器评分怎么算',{entries,planner:planner({kind:'capability',game:'gs',queries:['遗器 评分'],plugins:['miao-plugin'],entities:['知更鸟']})})
    assert.equal(c.game,'sr')
    assert.match(c.system,/meta-sr/)
    assert.doesNotMatch(c.system,/知更鸟•晴歌/)
    assert.doesNotMatch(c.system,/meta-gs/)
})
test('ordinary chat and missing capabilities do not receive arbitrary game context',async()=>{
    const c=await buildConversationContext({},'今天有点累',{entries,root:'/not-real',planner:planner({kind:'chat',game:'unknown',queries:[],plugins:[],entities:[]})})
    assert.equal(c.helpMatched,false)
    assert.doesNotMatch(c.system,/运行时 music-plugin/)
})
test('follow-up passes scoped history to planner; new topic can select another game',async()=>{
    let seen
    const c=await buildConversationContext({},'那怎么更新',{entries,root:'/not-real',history:[{role:'user',content:'刚才问角色面板'},{role:'assistant',content:'可以查看星铁面板'}],planner:async messages=>{
        seen=messages
        return JSON.stringify({kind:'capability',game:'sr',queries:['面板 更新'],plugins:['miao-plugin'],entities:[]})
    }})
    assert.match(seen[1].content,/角色面板/)
    assert.equal(c.game,'sr')
})
test('broken planner falls back to keyword lookup, not an empty reply',async()=>{
    const c=await buildConversationContext({},'危战排名',{entries,root:'/not-real',planner:async()=>{throw new Error('offline')}})
    assert.equal(c.planStatus,'failed')
    assert.match(c.system,/Axiu-Plugin/)
})
test('unregistered plugins requested by planner cannot expose their documents',async()=>{
    const c=await buildConversationContext({},'新增功能',{entries,root:'/not-real',planner:planner({kind:'capability',game:'unknown',queries:['账号'],plugins:['disabled-plugin'],entities:[]})})
    assert.equal(c.helpMatched,false)
})
test('intent output is bounded and malformed responses rejected',()=>{
    assert.equal(parseIntent('胡乱回答'),null)
    assert.equal(parseIntent('{"kind":"execute","game":"gs"}'),null)
    const p=parseIntent(JSON.stringify({kind:'image',game:'unknown',queries:Array(99).fill('x'),observation:'x'.repeat(9000)}))
    assert.equal(p.queries.length,4)
    assert.equal(p.observation.length,600)
})
test('conditional handler failures cannot be presented as current plugin state', async()=>{
    const r=await searchKnowledge('点歌', [{plugin:'rconsole-plugin',source:'运行时 rconsole-plugin',title:'点歌',reg:'^#点歌',text:'已注册：^#点歌\n当前未开启网易云点歌\n并未获取云服务歌曲'}],{root:'/not-real'})
    assert.match(r,/#点歌/)
    assert.doesNotMatch(r,/当前未开启|并未获取/)
})
test('Star Rail document retrieval excludes Genshin example commands', async()=>{
    const r=await searchKnowledge('星铁 更新面板 米游社',[{plugin:'genshin',source:'运行时 genshin',title:'原神 星铁 更新面板',reg:'^#(星铁|原神)?更新面板$',text:'更新面板'}],{game:'sr',plugins:['genshin']})
    assert.match(r,/\*更新面板/)
    assert.doesNotMatch(r,/#刻晴/)
})

test('concrete examples are validated and prefer the requested feature',()=>{
    const reg='^#(原神)?(深渊|幽境危战|危战)(多人|组队)?(排名|排行)'
    const examples=commandExamples(reg,'幽境危战 排名')
    assert.equal(examples[0],'#幽境危战排名')
    assert.ok(examples.every(s=>new RegExp(reg).test(s)))
    assert.deepEqual(commandExamples('^#查询([0-9]{9})$','查询'),[])
})

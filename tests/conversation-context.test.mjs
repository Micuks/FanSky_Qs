import test from 'node:test'
import assert from 'node:assert/strict'
import {buildConversationContext, conversationKey, retrieveHelp, withoutImages} from '../apps/OpenAI/ConversationContext.js'

const entries = [
    {plugin: 'miao-plugin', source: '运行时 miao-plugin', title: '角色面板 评分 圣遗物 遗器', text: '查看角色面板评分', reg: '^#.*(面板|圣遗物|遗器)$'},
    {plugin: 'genshin', source: '运行时 genshin qrCodeLogin', title: '扫码登录', text: '给机器人发送#扫码登录，国服扫码绑定米游社', reg: '^#?(扫码|二维码)(登录|绑定)$'}
]
const options = {entries, planner: async () => JSON.stringify({kind:'image',game:'gs',queries:['芙宁娜 面板 评分权重'],plugins:['miao-plugin'],entities:['芙宁娜']})}
const image = 'https://gchat.qpic.cn/example-panel.png'
test('quoted OneBot image and text survive a short numeric question', async () => {
    const c = await buildConversationContext({message: [{type: 'reply', id: 1}], getReply: async () => ({message: [
        {type: 'text', text: '芙宁娜面板'}, {type: 'image', url: image}
    ]})}, '怎么95', options)
    assert.equal(c.quoteStatus, 'resolved')
    assert.equal(c.imageCount, 1)
    assert.match(c.content[0].text, /怎么95/)
    assert.match(c.content[0].text, /芙宁娜面板/)
    assert.equal(c.content[1].image_url.url, image)
    assert.match(c.system, /charWeight/)
    assert.match(c.system, /芙宁娜.*95/)
})
test('login retrieves installed handler help and exact command', async () => {
    const c = await buildConversationContext({message: []}, '米游社登录', {entries})
    assert.match(c.system, /qrCodeLogin/)
    assert.match(c.system, /#扫码登录/)
    assert.match(c.system, /国服/)
})
test('icqq source fallback fetches quoted image once', async () => {
    const c = await buildConversationContext({source: {seq: 12}, group: {getChatHistory: async (seq, count) => {
        assert.equal(seq, 12); assert.equal(count, 1)
        return [{message: [{type: 'image', data: {url: image}}]}]
    }}}, '这个呢')
    assert.equal(c.imageCount, 1)
})
test('quote timeout is visible rather than silently losing context', async () => {
    const c = await buildConversationContext({getReply: () => new Promise(() => {})}, '怎么95', {quoteTimeoutMs: 10})
    assert.equal(c.quoteStatus, 'unavailable')
    assert.match(c.content, /原消息读取失败/)
})
test('direct images work; duplicate and local file paths are not forwarded', async () => {
    const c = await buildConversationContext({message: [
        {type: 'image', url: image}, {type: 'image', url: image}, {type: 'image', file: '/etc/passwd'}
    ]}, '看看')
    assert.equal(c.imageCount, 1)
    assert.match(c.content[0].text, /缺少可用链接/)
})
test('unknown help does not invent commands', async () => {
    assert.equal(await retrieveHelp('完全陌生的功能', {root: '/nonexistent-test-root'}), '')
})
test('history is separated across bots, groups and private chats', () => {
    const e = {self_id: 1, user_id: 2, isGroup: true, group_id: 3}
    assert.notEqual(conversationKey(e), conversationKey({...e, group_id: 4}))
    assert.notEqual(conversationKey(e), conversationKey({...e, self_id: 4}))
    assert.notEqual(conversationKey(e), conversationKey({...e, isGroup: false}))
})
test('expired images are removed from history but text remains', () => {
    assert.match(withoutImages([{type: 'text', text: '怎么95'}, {type: 'image_url', image_url: {url: image}}]), /怎么95/)
    assert.doesNotMatch(withoutImages([{type: 'image_url', image_url: {url: image}}]), /https:/)
})
test('Waylay hash-addressed cache images are included without allowing arbitrary local URLs', async () => {
    const url = 'http://127.0.0.1:3001/file/' + 'a'.repeat(32) + '.jpg'
    const c = await buildConversationContext({getReply: async () => ({message: [{type: 'image', url}]})}, '怎么95', options)
    assert.equal(c.imageCount, 1)
    assert.equal(c.content[1].image_url.url, url)
    assert.match(c.system, /character\/芙宁娜\/artis.js/)
    const bad = await buildConversationContext({message: [{type: 'image', url: 'http://127.0.0.1:3001/admin'}]}, '看看')
    assert.equal(bad.imageCount, 0)
})

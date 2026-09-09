import test from 'node:test'
import assert from 'node:assert/strict'

const requests = []
globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return {ok: true, json: async () => ({choices: [{message: {content: options.body.includes('上下文检索器') ? JSON.stringify({kind:'capability',game:'unknown',queries:['扫码登录'],plugins:[],entities:[]}) : '测试回复'}}]})}
}
globalThis.logger = {info() {}, debug() {}}
globalThis.Bot = {logger: globalThis.logger}
globalThis.redis = {
    get: async key => key === 'FanSky:OpenAI:Person:Default' ? JSON.stringify({Person: '测试人设'}) : key === 'FanSky:OpenAI:Proxy:Default' ? JSON.stringify({Proxy: '0.0.0.0:0'}) : null,
    set: async () => {}, del: async () => {}, expire: async () => {}
}
const {ModelGPT3Turbo, DelGPT3TurboList, ResetGPT3TurboList} = await import('../apps/OpenAI/ModelGPT3Turbo.js')
const config = {Model_list: ['test-vision'], Model: 1, requestUrl: 'http://127.0.0.1:1', Persona: '测试人设', Text_img: 9999, ModelMode: 2}
const event = {self_id: 1, user_id: 2, group_id: 3, isGroup: true, msg: '怎么95', message: [], reply: async () => {}}

test('actual model request includes quoted media, help, isolated history and reset', async () => {
    await DelGPT3TurboList()
    await ModelGPT3Turbo({...event, getReply: async () => ({message: [{type: 'image', url: 'https://gchat.qpic.cn/panel.png'}]})}, 'mock', config, '不限')
    const first = requests.at(-1)
    assert.equal(first.messages[0].content, '测试人设')
    assert.match(first.messages[1].content, /本轮本地资料/)
    assert.equal(first.messages.at(-1).content[1].image_url.url, 'https://gchat.qpic.cn/panel.png')
    await ModelGPT3Turbo({...event, msg: '米游社登录'}, 'mock', config, '不限')
    const second = requests.at(-1)
    assert.match(second.messages[1].content, /未检索到匹配/)
    assert.equal(typeof second.messages[2].content, 'string')
    assert.match(second.messages[2].content, /历史图片/)
    assert.equal(second.messages.filter(m => m.role === 'assistant').length, 1)
    await ModelGPT3Turbo({...event, group_id: 4, msg: '你好'}, 'mock', config, '不限')
    assert.equal(requests.at(-1).messages.length, 3)
    await ResetGPT3TurboList(event)
    await ModelGPT3Turbo({...event, msg: '你好'}, 'mock', config, '不限')
    assert.equal(requests.at(-1).messages.length, 3)
})

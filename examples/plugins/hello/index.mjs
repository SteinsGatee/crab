// 示例插件：复制到 ~/.crab/plugins/hello/index.mjs 即可加载
export default {
  name: 'hello',
  description: '示例：注册一个工具、一个命令和一个接口',
  setup(kernel) {
    kernel.tool({
      name: 'hello_world',
      description: '向某人问好（示例工具）',
      readOnly: true,
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      execute: async (input) => ({ text: `你好，${input.name}！` }),
    });
    kernel.command({ name: 'hello', summary: '示例命令', run: async (args) => console.log(`你好，${args[0] ?? '世界'}`) });
    kernel.route({ method: 'GET', path: '/api/hello', handler: (ctx) => ctx.json(200, { hello: 'world' }) });
  },
};

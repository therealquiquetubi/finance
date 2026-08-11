export async function healthRoutes(app) {
  app.get('/health/live', async () => ({ status: 'ok' }))

  app.get('/health/ready', async (_request, reply) => {
    try {
      await app.db.query('SELECT 1')
      return { status: 'ready' }
    } catch (error) {
      app.log.warn({ err: error }, 'Readiness database probe failed')
      return reply.code(503).send({ status: 'unready' })
    }
  })
}

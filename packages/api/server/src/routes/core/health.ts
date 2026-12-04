import { Hono } from 'hono'
import { healthFacts } from '@lucky/bootstrap'

const app = new Hono()

app.get('/', c => c.json(healthFacts()))

export default app

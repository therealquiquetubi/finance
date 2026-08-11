import { readId } from '../../lib/validation.js'
import { assertAuthenticatedCsrf, authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { findCategory, listCategories } from './categories.repository.js'
import { archiveCategory, createCategory, editCategory } from './categories.service.js'

function idFrom(request) {
  try { return readId(request.params.id) } catch { throw Object.assign(new Error('Category not found'), { statusCode: 404 }) }
}

const friendlyError = (error) => error.code === '23505'
  ? 'An active category already uses that name' : error.message

function renderForm(reply, request, data) {
  return reply.code(data.statusCode ?? 200).viewAsync('pages/categories/form.njk', {
    ...data, ...authenticatedViewContext(request)
  })
}

export async function categoriesRoutes(app) {
  app.get('/categories', { preHandler: requireAuthentication }, async (request, reply) => reply.viewAsync('pages/categories/index.njk', {
    title: 'Categories', categories: await listCategories(app.db, request.auth.user.id),
    ...authenticatedViewContext(request)
  }))

  app.get('/categories/new', { preHandler: requireAuthentication }, (request, reply) => renderForm(reply, request, {
    title: 'Add category', heading: 'Add category', action: '/categories', submitLabel: 'Create category', values: { kind: 'expense' }
  }))

  app.post('/categories', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    try {
      await createCategory(app.db, { userId: request.auth.user.id, input: request.body })
      return reply.redirect('/categories', 303)
    } catch (error) {
      return renderForm(reply, request, { statusCode: 422, title: 'Add category', heading: 'Add category',
        action: '/categories', submitLabel: 'Create category', values: request.body, error: friendlyError(error) })
    }
  })

  app.get('/categories/:id/edit', { preHandler: requireAuthentication }, async (request, reply) => {
    const category = await findCategory(app.db, request.auth.user.id, idFrom(request))
    if (!category) throw Object.assign(new Error('Category not found'), { statusCode: 404 })
    return renderForm(reply, request, { title: `Edit ${category.name}`, heading: `Edit ${category.name}`,
      action: `/categories/${category.id}/edit`, submitLabel: 'Save category', values: category, category })
  })

  app.post('/categories/:id/edit', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const categoryId = idFrom(request)
    try {
      const result = await editCategory(app.db, { userId: request.auth.user.id, categoryId, input: request.body })
      if (!result) throw Object.assign(new Error('Category not found'), { statusCode: 404 })
      return reply.redirect('/categories', 303)
    } catch (error) {
      if (error.statusCode === 404) throw error
      const category = await findCategory(app.db, request.auth.user.id, categoryId)
      return renderForm(reply, request, { statusCode: error.statusCode ?? 422, title: 'Edit category',
        heading: 'Edit category', action: `/categories/${categoryId}/edit`, submitLabel: 'Save category',
        values: request.body, category, error: friendlyError(error) })
    }
  })

  app.post('/categories/:id/archive', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const result = await archiveCategory(app.db, { userId: request.auth.user.id, categoryId: idFrom(request) })
    if (!result) throw Object.assign(new Error('Category not found'), { statusCode: 404 })
    return reply.redirect('/categories', 303)
  })
}

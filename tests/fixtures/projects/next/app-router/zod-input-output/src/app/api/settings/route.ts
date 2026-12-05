/**
 * Get settings
 * @response SettingsSchema
 * @tag Settings
 * @openapi
 */
export async function GET() {
  return Response.json({});
}

/**
 * Update settings
 * @body SettingsSchema
 * @response SettingsSchema
 * @response 400:SettingsErrorSchema
 * @tag Settings
 * @openapi
 */
export async function PUT() {
  return Response.json({});
}

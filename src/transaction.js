// Preserve the original transaction error and discard a broken connection on release.
export async function rollbackSafely(client) {
  try {
    await client.query('ROLLBACK');
    return undefined;
  } catch (error) {
    return error;
  }
}

export function shouldShowRequestDetailsLoading(
  loadedRequestId: string | undefined,
  currentRequestId: string | undefined
): boolean {
  if (!currentRequestId) return false;
  return loadedRequestId !== currentRequestId;
}

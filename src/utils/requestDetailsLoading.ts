/**
 * Determines whether the request details section should display
 * a loading state while the selected request is being loaded.
 *
 * @param loadedRequestId - ID of the request whose details are already loaded.
 * @param currentRequestId - ID of the request currently selected by the user.
 * @returns true if the current request is not loaded yet, otherwise false.
 */
export function shouldShowRequestDetailsLoading(
  loadedRequestId: string | undefined,
  currentRequestId: string | undefined
): boolean {
  // No request is currently selected, so loading is not required.
  if (!currentRequestId) {
    return false;
  }

  // Show loading when the loaded request does not match
  // the request currently selected by the user.
  const isDifferentRequest = loadedRequestId !== currentRequestId;

  return isDifferentRequest;
}

/** Derive one request image's dimensions and byte budgets from the account settings. */
import { requestImageDimensions, type ImageAttachmentRef, type ImageRequestTarget } from '@deepseek-ai/dsh-attachment'
import type { Config } from '../config.js'

/**
 * Mirror the Host pi-ai budget: share the request bytes across the configured
 * image count, convert base64 characters to raw bytes, then apply the per-image cap.
 */
export function requestImageTarget(config: Config, image: ImageAttachmentRef): ImageRequestTarget {
  const allocated = Math.floor(config.maxRequestImageBytes / config.requestImageBudgetCount / 4) * 3
  const maxImageBytes = Math.min(allocated, config.requestImageMaxBytes)
  return {
    ...requestImageDimensions(image.width, image.height, config.requestImagePixelBudget),
    maxImageBytes,
    imageTargetBytes: maxImageBytes,
  }
}

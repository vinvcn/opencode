import { Image } from "@opencode/core/image"
import { Effect, Layer } from "effect"

/** Passthrough resizer for tests that build Tool.node without a Location. */
export const imagePassthrough = Layer.mock(Image.Service, {
  limits: Effect.succeed({ autoResize: true, maxWidth: 2000, maxHeight: 2000, maxBase64Bytes: 5 * 1024 * 1024 }),
  normalize: (_resource, content) => Effect.succeed(content),
})

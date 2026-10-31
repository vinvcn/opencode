import { describe, expect, test } from "bun:test"
import { Message, ToolResultPart, Media } from "@opencode/ai/effect"
import { boundImages, boundImagesPerRequest, unsupportedParts } from "@opencode/core/session/model-request"

const capabilities = (input: string[]) => ({ tools: true, input, output: ["text"] })

describe("SessionModelRequest.unsupportedParts", () => {
  test("replaces unsupported user media with a visible error", () => {
    const messages = unsupportedParts(
      [
        Message.user([
          Message.text("Describe these files"),
          { type: "media", media: Media.base64("aGVsbG8=", "image/png"), filename: "logo.png" },
          { type: "media", media: Media.base64("JVBERg==", "application/pdf"), filename: "document.pdf" },
        ]),
      ],
      capabilities(["text"]),
    )

    expect(messages[0]?.content).toEqual([
      Message.text("Describe these files"),
      Message.text('ERROR: Cannot read "logo.png" (this model does not support image input). Inform the user.'),
      Message.text('ERROR: Cannot read "document.pdf" (this model does not support pdf input). Inform the user.'),
    ])
  })

  test("replaces unsupported media nested in tool results", () => {
    const messages = unsupportedParts(
      [
        Message.tool(
          ToolResultPart.make({
            id: "call_1",
            name: "read",
            result: {
              type: "content",
              value: [
                { type: "text", text: "Image read successfully" },
                { type: "file", uri: "data:image/png;base64,aGVsbG8=", mime: "image/png", name: "logo.png" },
              ],
            },
          }),
        ),
      ],
      capabilities(["text"]),
    )

    expect(messages[0]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [
          { type: "text", text: "Image read successfully" },
          {
            type: "text",
            text: 'ERROR: Cannot read "logo.png" (this model does not support image input). Inform the user.',
          },
        ],
      },
    })
  })

  test("replaces images xAI cannot decode and keeps png, jpeg and webp", () => {
    const image = (mime: string, name: string) => ({
      type: "media" as const,
      media: Media.base64("aGVsbG8=", mime),
      filename: name,
    })
    const user = [image("image/png", "a.png"), image("image/jpeg", "b.jpg"), image("image/webp", "c.webp")]
    const messages = [
      Message.user([...user, image("image/gif", "d.gif")]),
      Message.tool(
        ToolResultPart.make({
          id: "call_1",
          name: "read",
          result: {
            type: "content",
            value: [
              { type: "text", text: "Image read successfully" },
              { type: "file", uri: "data:image/gif;base64,R0lGODlh", mime: "image/gif", name: "e.gif" },
            ],
          },
        }),
      ),
    ]
    const result = unsupportedParts(messages, capabilities(["text", "image"]), "xai")

    expect(result[0]?.content).toEqual([
      ...user,
      Message.text('ERROR: Cannot read "d.gif" (this model does not support image/gif input). Inform the user.'),
    ])
    expect(result[1]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [
          { type: "text", text: "Image read successfully" },
          {
            type: "text",
            text: 'ERROR: Cannot read "e.gif" (this model does not support image/gif input). Inform the user.',
          },
        ],
      },
    })
    expect(unsupportedParts(messages, capabilities(["text", "image"]), "openai")).toEqual(messages)
  })

  test("preserves supported media", () => {
    const message = Message.user({ type: "media", media: Media.base64("aGVsbG8=", "image/png") })
    expect(unsupportedParts([message], capabilities(["text", "image"]))[0]?.content).toEqual(message.content)
  })

  test("returns the same messages when nothing is unsupported", () => {
    const messages = [
      Message.user([Message.text("hi"), { type: "media", media: Media.base64("aGVsbG8=", "image/png") }]),
      Message.assistant("hello"),
      Message.tool(
        ToolResultPart.make({
          id: "call_1",
          name: "read",
          result: {
            type: "content",
            value: [{ type: "file", uri: "data:image/png;base64,aGVsbG8=", mime: "image/png", name: "logo.png" }],
          },
        }),
      ),
    ]
    const result = unsupportedParts(messages, capabilities(["text", "image"]))
    expect(result).toHaveLength(messages.length)
    result.forEach((message, index) => expect(message).toBe(messages[index]))
  })

  test("rebuilds only messages with unsupported media", () => {
    const text = Message.user("plain")
    const supported = Message.tool(
      ToolResultPart.make({
        id: "call_1",
        name: "read",
        result: { type: "content", value: [{ type: "text", text: "no files" }] },
      }),
    )
    const tool = ToolResultPart.make({
      id: "call_2",
      name: "read",
      result: {
        type: "content",
        value: [
          { type: "text", text: "Read" },
          { type: "file", uri: "data:application/pdf;base64,JVBERg==", mime: "application/pdf" },
        ],
      },
    })
    const unsupported = Message.make({ role: "tool", content: [tool, Message.text("caption")] })
    const result = unsupportedParts([text, supported, unsupported], capabilities(["text"]))

    expect(result[0]).toBe(text)
    expect(result[1]).toBe(supported)
    expect(result[2]).not.toBe(unsupported)
    expect(result[2]).toBeInstanceOf(Message)
    expect(result[2]?.content[1]).toEqual(Message.text("caption"))
    expect(result[2]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [
          { type: "text", text: "Read" },
          { type: "text", text: "ERROR: Cannot read pdf (this model does not support pdf input). Inform the user." },
        ],
      },
    })
    expect(tool.result).toMatchObject({
      type: "content",
      value: [
        { type: "text", text: "Read" },
        { type: "file", mime: "application/pdf" },
      ],
    })
  })
})

describe("SessionModelRequest.boundImages", () => {
  test("preserves images below the trigger", () => {
    const messages = [Message.user({ type: "media", media: Media.base64("aGVsbG8=", "image/png") })]
    expect(boundImages(messages)).toBe(messages)
  })

  test("replaces oldest images until the retained payload reaches the target", () => {
    const image = "a".repeat(9 * 1024 * 1024)
    const text = Message.user("plain")
    const third = Message.user({ type: "media", media: Media.base64(image, "image/png"), filename: "third.png" })
    const messages = [
      Message.user({ type: "media", media: Media.base64(image, "image/png"), filename: "first.png" }),
      text,
      Message.user({ type: "media", media: Media.base64(image, "image/png"), filename: "second.png" }),
      third,
    ]
    const result = boundImages(messages)

    expect(result[0]).toBeInstanceOf(Message)
    expect(result[0]?.content).toEqual([Message.text(expect.stringContaining("image was removed"))])
    expect(result[1]).toBe(text)
    expect(result[2]).not.toBe(messages[2])
    expect(result[2]?.content[0]).toMatchObject({ type: "text" })
    expect(result[3]).toBe(third)
  })

  test("keeps the replaced prefix stable as new images arrive, so the prompt cache survives", () => {
    const image = (name: string) =>
      Message.user({ type: "media", media: Media.base64("a".repeat(3 * 1024 * 1024), "image/png"), filename: name })
    const removed = (messages: ReturnType<typeof boundImages>) =>
      messages.filter((message) => message.content[0]?.type === "text").length
    const history = Array.from({ length: 9 }, (_, i) => image(`${i}.png`))

    // 27 MiB passes the 25 MiB trigger: the oldest four go, leaving 15 MiB.
    expect(removed(boundImages(history))).toBe(4)
    // Each later image used to move the cut by one; now the cut holds until the kept payload passes the trigger again.
    expect(removed(boundImages([...history, image("9.png")]))).toBe(4)
    expect(removed(boundImages([...history, image("9.png"), image("10.png"), image("11.png")]))).toBe(4)
    expect(removed(boundImages([...history, ...Array.from({ length: 4 }, (_, i) => image(`${9 + i}.png`))]))).toBe(8)
  })

  test("replaces images nested in tool results", () => {
    const image = "a".repeat(13 * 1024 * 1024)
    const result = boundImages([
      Message.tool(
        ToolResultPart.make({
          id: "call_1",
          name: "read",
          result: {
            type: "content",
            value: [
              { type: "file", uri: `data:image/png;base64,${image}`, mime: "image/png", name: "first.png" },
              { type: "file", uri: `data:image/png;base64,${image}`, mime: "image/png", name: "second.png" },
            ],
          },
        }),
      ),
    ])

    expect(result[0]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [{ type: "text" }, { type: "file", name: "second.png" }],
      },
    })
  })
})

describe("SessionModelRequest.boundImagesPerRequest", () => {
  const user = (mime: string, name: string) =>
    Message.user({ type: "media", media: Media.base64("aGVsbG8=", mime), filename: name })

  test("preserves messages under the limit", () => {
    const messages = [user("image/png", "first.png"), Message.tool(
      ToolResultPart.make({
        id: "call_1",
        name: "read",
        result: {
          type: "content",
          value: [{ type: "file", uri: "data:image/png;base64,aGVsbG8=", mime: "image/png", name: "read.png" }],
        },
      }),
    )]
    expect(boundImagesPerRequest(messages, 3)).toBe(messages)
  })

  test("counts images and PDFs across user messages and tool results", () => {
    const messages = [
      user("image/png", "one.png"),
      user("application/pdf", "two.pdf"),
      Message.tool(
        ToolResultPart.make({
          id: "call_1",
          name: "read",
          result: {
            type: "content",
            value: [{ type: "file", uri: "data:application/pdf;base64,aGVsbG8=", mime: "application/pdf" }],
          },
        }),
      ),
    ]
    // Three counted parts: two fit, the oldest (one.png) is omitted first.
    const result = boundImagesPerRequest(messages, 2)
    expect(result[0]?.content).toEqual([
      Message.text(expect.stringContaining("reached the 2-image limit")),
    ])
    expect(result[1]).toBe(messages[1])
    // At the cap, the newest image-bearing tool result is flagged.
    expect(result[2]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [
          { type: "file", mime: "application/pdf" },
          { type: "text", text: expect.stringContaining("Image budget full") },
        ],
      },
    })
  })

  test("keeps the newest images and names each omitted file", () => {
    const messages = [
      user("image/png", "first.png"),
      user("image/jpeg", "second.jpg"),
      user("image/webp", "third.webp"),
    ]
    const result = boundImagesPerRequest(messages, 1)
    expect(result[0]?.content).toEqual([
      Message.text(expect.stringContaining('"first.png" was removed because the request reached the 1-image limit')),
    ])
    expect(result[1]?.content).toEqual([Message.text(expect.stringContaining('"second.jpg"'))])
    expect(result[2]).toBe(messages[2])
  })

  test("evicts images nested in tool results in order", () => {
    const file = (name: string) => ({ type: "file" as const, uri: `data:image/png;base64,aGVsbG8=`, mime: "image/png", name })
    const result = boundImagesPerRequest(
      [
        Message.tool(ToolResultPart.make({ id: "call_1", name: "read", result: { type: "content", value: [file("old.png")] } })),
        Message.tool(ToolResultPart.make({ id: "call_2", name: "read", result: { type: "content", value: [file("new.png")] } })),
      ],
      1,
    )
    expect(result[0]?.content[0]).toMatchObject({
      type: "tool-result",
      result: { type: "content", value: [{ type: "text", text: expect.stringContaining('"old.png"') }] },
    })
    // At the cap, the newest surviving image's tool result is flagged.
    expect(result[1]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [file("new.png"), { type: "text", text: expect.stringContaining("Image budget full") }],
      },
    })
  })

  test("flags the newest image-bearing tool result when the budget is full", () => {
    const file = (name: string) => ({ type: "file" as const, uri: `data:image/png;base64,aGVsbG8=`, mime: "image/png", name })
    const older = Message.user("plain")
    const messages = [
      older,
      Message.tool(ToolResultPart.make({ id: "call_1", name: "read", result: { type: "content", value: [file("a.png")] } })),
      Message.tool(ToolResultPart.make({ id: "call_2", name: "read", result: { type: "content", value: [file("b.png")] } })),
    ]
    const result = boundImagesPerRequest(messages, 2)

    expect(result[0]).toBe(older)
    expect(result[1]).toBe(messages[1])
    expect(result[2]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [file("b.png"), { type: "text", text: expect.stringContaining("Image budget full") }],
      },
    })
  })

  test("omits no note below the cap and tolerates images without any tool result", () => {
    const messages = [user("image/png", "solo.png")]
    expect(boundImagesPerRequest(messages, 2)).toBe(messages)
    expect(boundImagesPerRequest(messages, 1)).toEqual([messages[0]])
  })
})

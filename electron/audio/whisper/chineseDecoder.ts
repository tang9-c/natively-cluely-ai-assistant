/** Transformers.js v3 ignores Whisper prompt_ids. Supply the decoder prefix
 * explicitly and decode only newly generated tokens, never the context. */
interface WhisperPipeline {
  tokenizer: {
    encode(text: string, options: { add_special_tokens: false }): number[];
    decode(ids: bigint[], options: { skip_special_tokens: true }): string;
  };
  processor(audio: Float32Array): Promise<{ input_features: unknown }>;
  model: {
    generate(options: Record<string, unknown>): Promise<{ tolist(): bigint[][] }>;
  };
}

export async function decodeSimplifiedChinese(
  pipe: WhisperPipeline,
  audio: Float32Array,
  options: Record<string, unknown>,
  context: number[] | null,
): Promise<string> {
  const encode = (text: string) => pipe.tokenizer.encode(text, { add_special_tokens: false });
  const start = encode('<|startofprev|>');
  const style = encode('大家好，欢迎参加今天的会议。');
  const controls = encode('<|startoftranscript|><|zh|><|transcribe|><|notimestamps|>');
  const prefix = [...start, ...style, ...(context ?? []).slice(0, 224 - style.length), ...controls];
  const { input_features } = await pipe.processor(audio);
  const output = await pipe.model.generate({
    ...options,
    inputs: input_features,
    decoder_input_ids: prefix,
    return_timestamps: false,
  });
  return pipe.tokenizer.decode(output.tolist()[0].slice(prefix.length), { skip_special_tokens: true });
}

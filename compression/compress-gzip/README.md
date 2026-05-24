# @ambicuity/compress-gzip

> Gzip compression for Storely

Gzip compression for Storely.

## Install

```shell
npm install --save storely @ambicuity/compress-gzip
```

## Usage

```javascript
import Storely from '@ambicuity/storely';
import StorelyGzip from '@ambicuity/compress-gzip';

const storely = new Storely({store: new Map(), compression: new StorelyGzip()});

```

## Decompression safety

By default this adapter places no bound on decompressed output size — the underlying library will allocate whatever the input expands to. For trusted compressed data (e.g. values you wrote yourself), this is fine. For data from untrusted sources, set `maxOutputSize` to bound the output:

```typescript
new StorelyGzip({ maxOutputSize: 10 * 1024 * 1024 }); // 10 MiB cap
```

When the cap is exceeded, `decompress()` throws `StorelyDecompressionLimitError`. Note: the check is post-decompress — the full output buffer is allocated before the size is compared. For hostile input, also enforce an input-size limit at the transport layer.

## API

### @ambicuity/compress-gzip(\[options])

#### options

All options for `@ambicuity/compress-gzip` are based on the package [compress-gzip](https://github.com/nodeca/pako#readme)

## Limitations

This adapter buffers entire values in memory. There is no streaming API. For values larger than ~10 MB, consider chunking at the application layer or storing the data outside Storely and caching a reference.

## License

[MIT © Ritesh Rana](LICENSE)
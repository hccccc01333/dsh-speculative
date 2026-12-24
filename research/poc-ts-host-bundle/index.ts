interface PocMarker {
  readonly loaded: boolean;
  readonly source: string;
}

export const name = 'dsh-speculative-ts-poc';

const marker: PocMarker = {
  loaded: true,
  source: 'index.ts via Node/Electron native type stripping',
};

export function apply(ctx: any): void {
  (globalThis as any).__dshSpeculativeTsPoc = marker;
  ctx.effect(() => () => {
    delete (globalThis as any).__dshSpeculativeTsPoc;
  });
}

import type { BrowserWindow } from 'electron'

/**
 * 印刷の仕上がり。いま開いている画面を PDF にして別の窓で見せ、そこから印刷するか保存する。
 * macOS の印刷パネルは仕上がりを見せないので、刷る前に確かめられる形をアプリの側で用意する。
 *
 * PDF はファイルにせずに持ち、窓を閉じたら捨てる（終了後に何も残さない）。
 */
export class PrintPreviews {
  private readonly sheets = new Map<string, Uint8Array<ArrayBuffer>>()
  private count = 0

  /** @param open 仕上がりを見せる窓を開く。 */
  constructor(private readonly open: (path: string) => BrowserWindow) {}

  async show(win: BrowserWindow): Promise<void> {
    // 見出しから目次（しおり）を作る＝元帳を全科目刷っても、目当ての科目へ飛べる。
    const pdf = await win.webContents.printToPDF({
      preferCSSPageSize: true,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
    })
    const id = String(++this.count)
    this.sheets.set(id, new Uint8Array(pdf))
    this.open(
      `/api/desktop/print/${id}/${encodeURIComponent(fileNameOf(win.getTitle()))}#navpanes=0`,
    ).once('closed', () => this.sheets.delete(id))
  }

  read(id: string): Uint8Array<ArrayBuffer> | null {
    return this.sheets.get(id) ?? null
  }
}

/** 保存するときのファイル名。窓の名前（画面・年度・帳簿）から、ファイル名に使えない文字を除く。 */
export const fileNameOf = (title: string): string =>
  `${title.replace(/[\\/:*?"<>|]/g, '_').trim() || '印刷'}.pdf`

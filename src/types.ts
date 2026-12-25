/** A single unpacked chart file: bare name (`notes.chart`) plus its bytes. */
export type ChartFile = { fileName: string; data: Uint8Array };

export type LoadedChart = {
  /** File name or folder path the chart was loaded from. */
  source: string;
  sourceType: 'sng' | 'zip' | 'folder';
  files: ChartFile[];
};

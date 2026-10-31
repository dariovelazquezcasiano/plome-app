export type TabKey = 'convert' | 'packages' | 'settings';

export type PackageSummary = {
  id: number;
  name: string;
  groupCount: number;
  pieceCount: number;
  done: boolean;
  updatedAt: string;
};

export type PlumbingPackage = {
  id: number;
  name: string;
  notes: string;
  done: boolean;
  design: PackageDesign | null;
  groups: PipeGroup[];
  updatedAt: string;
};

export type PackageDesign = {
  id: number;
  packageId: number;
  fileName: string;
  fileType: string;
  dataUrl: string;
  createdAt: string;
};

export type PackageDesignInput = {
  fileName: string;
  fileType: string;
  dataUrl: string;
};

export type PipeGroup = {
  id: number;
  packageId: number;
  pipeSize: string;
  sortOrder: number;
  pieces: PipePiece[];
};

export type PipePiece = {
  id: number;
  groupId: number;
  name: string;
  quantity: number;
  lengthInches: string;
  cutDone: boolean;
  sortOrder: number;
};

export type PieceInput = {
  name: string;
  quantity: number;
  lengthInches: string;
};

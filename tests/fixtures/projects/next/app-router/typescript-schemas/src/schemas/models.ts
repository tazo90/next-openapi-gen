export interface Base {
  id: string;
  name: string;
}

export interface Child extends Base {
  extra?: string;
  readonly ro: string;
}

export interface Thing {
  a: string;
  b?: string;
}

export type ApprovalStatus =
  | "approved"
  | { type: "denied"; reason: string }
  | { type: "pending"; token: string };

export type ApprovalView = {
  status: Exclude<ApprovalStatus, "approved">;
};

export type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };

export enum Status {
  Open = "open",
  Done = "done",
}

export interface Meta {
  assignee: string;
}

export interface Task {
  id: string;
  status: Status;
  meta: Meta;
}

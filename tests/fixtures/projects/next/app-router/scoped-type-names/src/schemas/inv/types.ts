export enum Status {
  Draft = "draft",
  Paid = "paid",
}

export interface Meta {
  invoiceNo: string;
}

export interface Invoice {
  id: string;
  status: Status;
  meta: Meta;
}

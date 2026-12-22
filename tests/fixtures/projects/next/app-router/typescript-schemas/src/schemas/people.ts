// Names that start with `T` + capital are ordinary types, not generic parameters.
export interface TPerson {
  home: string;
}

export type TUser = {
  id: string;
  name: string;
};

export interface Page<T> {
  items: T[];
  total: number;
}

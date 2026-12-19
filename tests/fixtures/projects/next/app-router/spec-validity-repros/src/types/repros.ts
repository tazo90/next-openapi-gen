export interface TPerson {
  home: string;
}

export interface Person {
  name: string;
}

export interface Page<T> {
  items: T[];
  total: number;
}

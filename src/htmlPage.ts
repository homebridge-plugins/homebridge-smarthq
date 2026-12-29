import type { DefaultTreeAdapterTypes } from 'parse5'

import { parse } from 'parse5'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

/**
 * The few things the login needs from a GE web page. This is not a general
 * library: one which can search a page in every way brings many packages along.
 */
export class HtmlElement {
  constructor(private readonly node: Node) {}

  attr(name: string): string | undefined {
    return (this.node as Element).attrs?.find(attr => attr.name === name)?.value
  }

  /** Every element with this tag inside this one, in page order, with these attributes if any are given. */
  all(tag: string, attributes: Record<string, string> = {}): HtmlElement[] {
    const found: HtmlElement[] = []
    const visit = (node: Node) => {
      for (const child of 'childNodes' in node
        ? node.childNodes
        : []) {
        const element = new HtmlElement(child)
        if ((tag === '*'
          ? 'tagName' in child
          : child.nodeName === tag)
        && Object.entries(attributes).every(([name, value]) => element.attr(name) === value)) {
          found.push(element)
        }
        visit(child)
      }
    }
    visit(this.node)
    return found
  }

  byId(id: string): HtmlElement | undefined {
    return this.all('*', { id })[0]
  }

  text(): string {
    if (this.node.nodeName === '#text') {
      return (this.node as DefaultTreeAdapterTypes.TextNode).value
    }
    return 'childNodes' in this.node
      ? this.node.childNodes.map(child => new HtmlElement(child).text()).join('')
      : ''
  }

  /** The value of an input. One which can be ticked counts as "on" when the page gives it no value. */
  value(): string {
    const ticks = ['checkbox', 'radio'].includes((this.attr('type') ?? 'text').toLowerCase())
    return this.attr('value') ?? (ticks ? 'on' : '')
  }

  /** The name and value of every input, also of a checkbox which is not ticked. */
  inputValues(): Record<string, string> {
    const values: Record<string, string> = {}
    for (const input of this.all('input')) {
      const name = input.attr('name')
      if (name) {
        values[name] = input.value()
      }
    }
    return values
  }

  /** What a browser sends for this form: no buttons, nothing disabled, and only ticked checkboxes. */
  submittedValues(): Record<string, string> {
    const values: Record<string, string> = {}
    for (const input of this.all('input')) {
      const name = input.attr('name')
      const type = (input.attr('type') ?? 'text').toLowerCase()
      const skipped = [
        'submit',
        'button',
        'image',
        'reset',
        'file',
      ].includes(type)
      || (['checkbox', 'radio'].includes(type) && input.attr('checked') === undefined)
      if (name && !skipped && input.attr('disabled') === undefined) {
        values[name] = input.value()
      }
    }
    return values
  }
}

export function parseHtml(html: string): HtmlElement {
  return new HtmlElement(parse(html))
}

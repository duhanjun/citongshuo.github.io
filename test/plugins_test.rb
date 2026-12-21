# frozen_string_literal: true

# 最小 Ruby 插件单测（Ruby 标准库 minitest，无需联网或额外依赖）
require 'minitest/autorun'
require 'tmpdir'
require 'fileutils'

# 用轻量 stub 捕获 Jekyll::Hooks，避免为单测启动完整 Jekyll 构建
module Jekyll
  class Generator
    def self.safe(*); end
    def self.priority(*); end
  end

  module Hooks
    class << self
      def registered
        @registered ||= []
      end

      def register(types, event, &block)
        registered << [types, event, block]
      end
    end
  end
end

module Liquid
  class Template
    def self.register_filter(*); end
  end

  class Generator; end
end

# ruby-pinyin 词典加载很重，单测用轻量 stub 覆盖 pinyin-slug.rb 的净化/赋值逻辑
module PinYin
  class << self
    attr_accessor :last_cleaned

    def sentence(text, separator: '-')
      self.last_cleaned = text
      'You-Zi-Jin-Hua'
    end
  end
end

module Kernel
  alias_method :require_without_pinyin_stub, :require
  def require(name)
    # ruby-pinyin / rqrcode 均为非 bundled 依赖；裸 ruby 单测不加载，
    # 用下方轻量替身覆盖 filter 分支，真实二维码生成由 bundle exec 的 Jekyll 构建覆盖。
    return true if %w[ruby-pinyin rqrcode].include?(name)
    require_without_pinyin_stub(name)
  end
end

# rqrcode 最小测试替身：仅用于验证 qr_svg 过滤器的空值/非空 SVG 分支。
module RQRCode
  class QRCode
    def initialize(_text); end

    def as_svg(**_options)
      '<svg></svg>'
    end
  end
end

ROOT = File.expand_path('..', __dir__)
require File.join(ROOT, '_plugins/image-lazyload.rb')
require File.join(ROOT, '_plugins/pagefind-ignore.rb')
require File.join(ROOT, '_plugins/qr_svg.rb')
require File.join(ROOT, '_plugins/last-modified.rb')
require File.join(ROOT, '_plugins/pinyin-slug.rb')

FakeSite = Struct.new(:source)
FakeDoc = Struct.new(:output, :output_ext, :site) do
  def output=(value)
    self[:output] = value
  end
end

class PluginsTest < Minitest::Test
  def post_render_hooks
    Jekyll::Hooks.registered.select { |(_, event, _)| event == :post_render }.map(&:last)
  end

  def test_image_lazyload_first_image_fetchpriority_and_second_lazy
    doc = FakeDoc.new('<p><img src="/img/a.png"></p><p><img src="/img/b.png"></p>', '.html', FakeSite.new(ROOT))
    post_render_hooks.each { |hook| hook.call(doc) }
    assert_includes doc.output, '<img fetchpriority="high" decoding="async" src="/img/a.png">'
    assert_includes doc.output, '<img loading="lazy" decoding="async" src="/img/b.png">'
  end

  def test_image_with_srcset_uses_webp_variants
    Dir.mktmpdir do |dir|
      FileUtils.mkdir_p(File.join(dir, 'img'))
      File.write(File.join(dir, 'img/sample-640.webp'), 'x')
      File.write(File.join(dir, 'img/sample-1080.webp'), 'x')
      tag = '<img src="/img/sample.png">'
      result = CitongshuoImages.with_srcset(tag, dir)
      assert_includes result, 'srcset="/img/sample-640.webp 640w, /img/sample-1080.webp 1080w"'
      assert_includes result, 'sizes="'
    end
  end

  def test_pagefind_ignore_adds_attribute_to_mermaid_pre
    doc = FakeDoc.new('<pre><code class="language-mermaid">graph TD</code></pre>', '.html', FakeSite.new(ROOT))
    post_render_hooks.each { |hook| hook.call(doc) }
    assert_includes doc.output, '<pre data-pagefind-ignore><code class="language-mermaid">'
    # 幂等：重复执行不应出现重复属性
    post_render_hooks.each { |hook| hook.call(doc) }
    refute_includes doc.output, 'data-pagefind-ignore data-pagefind-ignore'
  end

  def test_qr_svg_filter_handles_empty_input
    filter = Object.new.extend(Jekyll::QrSvgFilter)
    assert_equal '', filter.qr_svg(nil)
    assert_equal '', filter.qr_svg('')
    assert_includes filter.qr_svg('https://example.com'), '<svg'
  end

  def test_last_modified_reads_git_commit_time
    generator = Jekyll::LastModifiedGenerator.allocate
    stamp = generator.send(:git_commit_time, ROOT, '_config.yml')
    assert_kind_of Integer, stamp
    assert_operator stamp, :>, 0
    assert_nil generator.send(:git_commit_time, ROOT, '不存在的路径-xyz.md')
  end

  def test_pinyin_slug_sanitizes_han_slug_only
    doc = Struct.new(:data).new({ 'slug' => '游资-进化!' })
    plain = Struct.new(:data).new({ 'slug' => 'plain-slug' })
    site = Struct.new(:posts).new(Struct.new(:docs).new([doc, plain]))
    PinyinSlugGenerator.new.generate(site)
    assert_equal '游资-进化', PinYin.last_cleaned
    assert_equal 'you-zi-jin-hua', doc.data['slug']
    assert_equal 'plain-slug', plain.data['slug']
  end
end

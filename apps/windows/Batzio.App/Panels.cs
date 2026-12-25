using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Foundation;

namespace Batzio.App;

/// <summary>Lays children out left to right and wraps them onto new lines.</summary>
public sealed class WrapPanel : Panel
{
    public double Spacing { get; set; } = 8;

    // Layout rounding can make a line a hair wider than the space that was measured for it.
    private const double Slack = 0.5;

    protected override Size MeasureOverride(Size available)
    {
        double x = 0, y = 0, row = 0, width = 0;
        foreach (var child in Children)
        {
            child.Measure(new Size(available.Width, double.PositiveInfinity));
            var size = child.DesiredSize;
            if (x > 0 && x + size.Width > available.Width + Slack) { x = 0; y += row + Spacing; row = 0; }
            x += size.Width + Spacing;
            row = Math.Max(row, size.Height);
            width = Math.Max(width, x - Spacing);
        }
        return new Size(double.IsInfinity(available.Width) ? width : Math.Min(width, available.Width), y + row);
    }

    protected override Size ArrangeOverride(Size final)
    {
        double x = 0, y = 0, row = 0;
        foreach (var child in Children)
        {
            var size = child.DesiredSize;
            if (x > 0 && x + size.Width > final.Width + Slack) { x = 0; y += row + Spacing; row = 0; }
            child.Arrange(new Rect(x, y, Math.Min(size.Width, final.Width), size.Height));
            x += size.Width + Spacing;
            row = Math.Max(row, size.Height);
        }
        return final;
    }
}

/// <summary>Equal columns, as many as fit; every row is as tall as its tallest child.</summary>
public sealed class ColumnsPanel : Panel
{
    public double MinColumn { get; set; } = 220;
    public int MaxColumns { get; set; } = 4;
    public double Spacing { get; set; } = 12;
    /// <summary>Whether children that need fewer columns than would fit spread over the full width.</summary>
    public bool Fill { get; set; } = true;

    private (int Columns, double Width) Fit(double available)
    {
        var most = Fill ? Math.Max(1, Math.Min(MaxColumns, Children.Count)) : MaxColumns;
        if (double.IsInfinity(available)) return (most, MinColumn);
        var n = Math.Clamp((int)((available + Spacing) / (MinColumn + Spacing)), 1, most);
        return (n, Math.Max(0, (available - Spacing * (n - 1)) / n));
    }

    private double RowHeight(int first, int columns)
    {
        double height = 0;
        for (var i = first; i < Math.Min(first + columns, Children.Count); i++) height = Math.Max(height, Children[i].DesiredSize.Height);
        return height;
    }

    protected override Size MeasureOverride(Size available)
    {
        var (n, width) = Fit(available.Width);
        foreach (var child in Children) child.Measure(new Size(width, double.PositiveInfinity));
        double y = 0;
        for (var i = 0; i < Children.Count; i += n) y += (i > 0 ? Spacing : 0) + RowHeight(i, n);
        return new Size(n * width + Spacing * (n - 1), y);
    }

    protected override Size ArrangeOverride(Size final)
    {
        var (n, width) = Fit(final.Width);
        double y = 0;
        for (var i = 0; i < Children.Count; i += n)
        {
            var height = RowHeight(i, n);
            for (var c = 0; c < n && i + c < Children.Count; c++) Children[i + c].Arrange(new Rect(c * (width + Spacing), y, width, height));
            y += height + Spacing;
        }
        return final;
    }
}

/// <summary>
/// Two children side by side: the second keeps its own width (or <see cref="TrailWidth"/>) on the right.
/// When that leaves the first too little room, the second moves below it.
/// </summary>
public sealed class SplitPanel : Panel
{
    public double Spacing { get; set; } = 16;
    public double StackSpacing { get; set; } = 12;
    /// <summary>How narrow the first child may get before the two are stacked.</summary>
    public double MinLead { get; set; } = 280;
    public double TrailWidth { get; set; } = double.NaN;
    private bool _stacked;

    private double Trail => double.IsNaN(TrailWidth) ? Children[1].DesiredSize.Width : TrailWidth;
    private double Gap => Trail > 0 ? Spacing : 0;

    protected override Size MeasureOverride(Size available)
    {
        UIElement lead = Children[0], trail = Children[1];
        var full = new Size(available.Width, double.PositiveInfinity);
        var wanted = MinLead;
        if (double.IsNaN(TrailWidth))
        {
            lead.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            wanted = Math.Min(MinLead, lead.DesiredSize.Width);
            trail.Measure(full);
        }
        var rest = available.Width - Trail - Gap;
        _stacked = rest < wanted - 0.5;
        lead.Measure(_stacked ? full : new Size(Math.Max(0, rest), double.PositiveInfinity));
        if (!double.IsNaN(TrailWidth)) trail.Measure(_stacked ? full : new Size(TrailWidth, double.PositiveInfinity));
        return _stacked
            ? new Size(Math.Max(lead.DesiredSize.Width, trail.DesiredSize.Width), lead.DesiredSize.Height + Below + trail.DesiredSize.Height)
            : new Size(lead.DesiredSize.Width + Gap + Trail, Math.Max(lead.DesiredSize.Height, trail.DesiredSize.Height));
    }

    private double Below => Children[1].DesiredSize.Height > 0 ? StackSpacing : 0;

    protected override Size ArrangeOverride(Size final)
    {
        UIElement lead = Children[0], trail = Children[1];
        if (_stacked)
        {
            lead.Arrange(new Rect(0, 0, final.Width, lead.DesiredSize.Height));
            trail.Arrange(new Rect(0, lead.DesiredSize.Height + Below, final.Width, trail.DesiredSize.Height));
        }
        else
        {
            lead.Arrange(new Rect(0, 0, Math.Max(0, final.Width - Trail - Gap), final.Height));
            trail.Arrange(new Rect(Math.Max(0, final.Width - Trail), 0, Trail, final.Height));
        }
        return final;
    }
}

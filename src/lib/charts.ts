import {
  ArcElement,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
} from 'chart.js'

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  LineElement,
  PointElement,
  ArcElement,
  Filler,
  Tooltip,
  Legend,
)

export function chartPalette(dark: boolean) {
  return {
    text: dark ? '#a9a092' : '#5f584d',
    grid: dark ? 'rgba(169, 160, 146, 0.16)' : 'rgba(138, 129, 114, 0.18)',
    series: ['#1b1a17', '#8a6420', '#3d6b52', '#6f5f7d', '#8b3a34', '#4f6b73'],
  }
}

export function baseOptions(dark: boolean) {
  const palette = chartPalette(dark)
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        labels: { color: palette.text, usePointStyle: true, boxWidth: 8 },
      },
      tooltip: {
        backgroundColor: dark ? '#1e1c18' : '#fcfaf6',
        titleColor: palette.text,
        bodyColor: palette.text,
        borderColor: palette.grid,
        borderWidth: 1,
      },
    },
    scales: {
      x: {
        ticks: { color: palette.text, maxRotation: 45, minRotation: 0 },
        grid: { color: palette.grid },
      },
      y: {
        ticks: { color: palette.text },
        grid: { color: palette.grid },
        beginAtZero: true,
      },
    },
  }
}
